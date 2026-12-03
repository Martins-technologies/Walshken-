import {notifyClient} from "./client-notifications";
import {financeActivity,financeTerms,manualPaymentMethods,type CaseFinance,type Invoice} from "./client-finance-records";
import {paidOnInvoice} from "./client-payment-plans";
import {audit,date,fail,id,integer,now,one,pick,run,str,type Actor,type Db} from "./server";

const receiptNumber=(paymentId:string)=>"MR-"+paymentId;

export const manualPaymentProjection=`p.id,p.invoice_id,i.invoice_number,p.amount_minor,p.currency,false AS sandbox,
  CASE WHEN r.id IS NULL THEN 'Paid' ELSE 'Reversed' END AS status,
  p.reference AS provider_reference,'MR-'||p.id AS receipt_number,p.created_at,
  NULL::text AS confirmed_at,p.method AS manual_method,p.received_on::text AS received_on,r.created_at AS reversed_at`;

export const manualPaymentJoins=`FROM client_manual_payments p
  JOIN client_invoices i ON i.id=p.invoice_id AND i.org_id=p.org_id AND i.customer_id=p.customer_id
  LEFT JOIN client_manual_payment_reversals r ON r.payment_id=p.id AND r.org_id=p.org_id`;

async function requireSettledCheckout(db:Db,invoice:Invoice) {
  if(await one(db,`SELECT id FROM client_payments WHERE org_id=? AND invoice_id=?
    AND status IN ('Creating','Pending','Processing','Review') LIMIT 1`,invoice.org_id,invoice.id)){
    return fail(409,"Resolve the existing online checkout before changing this invoice balance.");
  }
}

export async function recordManualPayment(tx:Db,actor:Actor,c:CaseFinance,invoice:Invoice,data:Record<string,unknown>) {
  if(data.confirmed!==true)return fail(400,"Confirm that Walshken has already received this payment.");
  const paymentId=str(data.entry,"payment entry key",36);
  if(!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(paymentId)){
    return fail(400,"Refresh this invoice before recording a payment.");
  }
  const amount=integer(data.amountMinor,"payment amount",1,invoice.total_minor);
  const receivedOn=date(data.receivedOn,"payment received date")!;
  const method=pick(data.method,manualPaymentMethods,"payment method");
  const reference=financeTerms(data.reference,"payment reference",100);
  const notes=financeTerms(data.notes,"internal payment notes",500,false);
  const summary=`Recorded receipt ${receiptNumber(paymentId)} for ${invoice.invoice_number}.`+(notes?" Internal note: "+notes:"");
  const at=now();
  if(receivedOn>at.slice(0,10))return fail(400,"The received date cannot be in the future.");
  const previous=await one<{amount_minor:number;method:string;ref:string;received_on:string;employee_id:string|null;summary:string}>(tx,`SELECT p.amount_minor,p.method,
    p.reference AS ref,p.received_on::text AS received_on,a.employee_id,a.summary
    FROM client_manual_payments p JOIN client_finance_activity a ON a.entity_id=p.id AND a.org_id=p.org_id AND a.action='Manual payment recorded'
    WHERE p.org_id=? AND p.invoice_id=? AND p.id=?`,c.org_id,invoice.id,paymentId);
  if(previous){
    if(previous.amount_minor!==amount||previous.method!==method||previous.ref!==reference||previous.received_on!==receivedOn
      ||previous.employee_id!==actor.id||previous.summary!==summary){
      return fail(409,"This payment entry key already belongs to a different record. Refresh the invoice.");
    }
    return {id:paymentId,message:"This payment was already recorded."};
  }
  if(invoice.status!=="Open")return fail(409,"Only an open invoice can receive a manual payment.");
  await requireSettledCheckout(tx,invoice);
  const balance=invoice.total_minor-(await paidOnInvoice(tx,invoice)).amount;
  if(amount>balance)return fail(409,"The payment exceeds the current invoice balance.");
  if(await one(tx,`SELECT p.id FROM client_manual_payments p WHERE p.org_id=? AND p.invoice_id=?
    AND p.method=? AND p.reference=? AND NOT EXISTS (SELECT 1 FROM client_manual_payment_reversals r WHERE r.payment_id=p.id)`,
    c.org_id,invoice.id,method,reference))return fail(409,"A payment with that method and reference was already recorded for this invoice.");
  const saved=await one(tx,`INSERT INTO client_manual_payments(id,org_id,invoice_id,customer_id,amount_minor,currency,method,reference,received_on,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO NOTHING RETURNING id`,paymentId,c.org_id,invoice.id,c.customer_id,amount,invoice.currency,method,reference,receivedOn,at);
  if(!saved)return fail(409,"This payment entry key is already in use. Refresh the invoice.");
  await run(tx,"UPDATE client_invoices SET status=?,updated_at=? WHERE id=? AND org_id=?",amount===balance?"Paid":"Open",at,invoice.id,c.org_id);
  await financeActivity(tx,c,actor.id,"Manual payment recorded",paymentId,summary);
  await audit(tx,actor,"Manual client payment recorded","client finance",paymentId).run();
  await notifyClient(tx,c.customer_id,{type:"payment",title:"Payment recorded by Walshken",
    body:`A payment received outside online checkout was recorded for ${invoice.invoice_number}. See your receipt and updated balance.`,
    href:"/customer/payments",dedupeKey:"manual-payment:"+paymentId});
  return {id:paymentId,message:"Payment recorded and invoice balance updated."};
}

export async function reverseManualPayment(tx:Db,actor:Actor,c:CaseFinance,invoice:Invoice,data:Record<string,unknown>) {
  const paymentId=str(data.paymentId,"manual payment",80),reason=financeTerms(data.reason,"correction reason",500);
  const payment=await one<{id:string;reversed_at:string|null}>(tx,`SELECT p.id,r.created_at AS reversed_at
    FROM client_manual_payments p LEFT JOIN client_manual_payment_reversals r ON r.payment_id=p.id AND r.org_id=p.org_id
    WHERE p.id=? AND p.org_id=? AND p.invoice_id=? AND p.customer_id=?`,paymentId,c.org_id,invoice.id,c.customer_id);
  if(!payment)return fail(404,"Manual payment unavailable.");
  if(payment.reversed_at)return {id:paymentId,message:"This recorded payment was already reversed."};
  if(!["Open","Paid"].includes(invoice.status))return fail(409,"Only an issued invoice with settled checkout can be corrected.");
  await requireSettledCheckout(tx,invoice);
  const at=now(),reversal=id();
  await run(tx,`INSERT INTO client_manual_payment_reversals(id,org_id,invoice_id,customer_id,payment_id,created_at)
    VALUES(?,?,?,?,?,?)`,reversal,c.org_id,invoice.id,c.customer_id,paymentId,at);
  await run(tx,"UPDATE client_invoices SET status='Open',updated_at=? WHERE id=? AND org_id=?",at,invoice.id,c.org_id);
  await financeActivity(tx,c,actor.id,"Manual payment reversed",paymentId,reason);
  await audit(tx,actor,"Manual client payment reversed","client finance",paymentId).run();
  await notifyClient(tx,c.customer_id,{type:"payment",title:"Recorded payment corrected",
    body:`Walshken reversed a manually recorded payment for ${invoice.invoice_number}. See the corrected balance in Payments & Invoices.`,
    href:"/customer/payments",dedupeKey:"manual-payment-reversal:"+paymentId});
  return {id:paymentId,message:"Payment record reversed. The original entry and correction remain in the audit history."};
}
