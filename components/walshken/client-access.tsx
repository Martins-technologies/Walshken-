"use client";

import Link from "next/link";
import {Eye, EyeOff} from "lucide-react";
import {useEffect, useRef, useState, type FormEvent, type ReactNode} from "react";
import {Brand, Icon} from "./brand";
import styles from "./client-access.module.css";

type Mode = "login" | "register" | "reset" | "verify" | "reset-code";
type AccessReply = {challengeId?:string;message?:string;verified?:boolean;expiresAt?:string;resendAfter?:string};
type Challenge = {id:string;expiresAt?:string;resendAfter?:string};
type Pending = "submit" | "resend" | null;

export async function clientRequest<T>(path:string, data?:Record<string,unknown>, signal?:AbortSignal):Promise<T> {
  const res = await fetch(path,{cache:"no-store",signal,...(data?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)}:{})});
  const result = await res.json().catch(()=>null);
  if(!res.ok||!result)throw Object.assign(new Error(result?.error||"The request could not be completed."),{status:res.status});
  return result as T;
}

const screens:Record<Mode,{title:string;description:string;action:string;pending:string;icon:string;endpoint:string}> = {
  login:{title:"Welcome back.",description:"Sign in to view your immigration cases, documents and updates.",action:"Sign in",pending:"Signing in…",icon:"lock",endpoint:"sign-in"},
  register:{title:"Create your client account.",description:"Set up your account with an email address you can access.",action:"Send verification code",pending:"Sending verification code…",icon:"user",endpoint:"sign-up"},
  reset:{title:"Reset your password.",description:"Enter the email address you use for your Walshken account. If it’s eligible, we’ll email a reset code.",action:"Send reset code",pending:"Sending reset code…",icon:"lock",endpoint:"password-reset"},
  verify:{title:"Verify your email.",description:"Enter the six-digit code from your email to finish setting up your account.",action:"Verify and sign in",pending:"Verifying…",icon:"mail",endpoint:"verify"},
  "reset-code":{title:"Set a new password.",description:"Enter the reset code from your email, then choose a new password.",action:"Save new password",pending:"Saving new password…",icon:"lock",endpoint:"password-reset-confirm"},
};

function nextChallenge(reply:AccessReply):Challenge {
  if(!reply.challengeId)throw new Error("Start a new verification request to continue.");
  return {id:reply.challengeId,expiresAt:reply.expiresAt,resendAfter:reply.resendAfter};
}

function remaining(at:string|undefined,time:number) {
  if(!at)return null;
  const stamp=Date.parse(at);
  return Number.isFinite(stamp)?Math.max(0,Math.ceil((stamp-time)/1000)):null;
}

function useChallengeTiming(challenge:Challenge|null) {
  const [time,setTime]=useState(0);
  useEffect(()=>{
    if(!challenge)return;
    const tick=()=>setTime(Date.now());
    tick();
    const timer=window.setInterval(tick,1000);
    return()=>window.clearInterval(timer);
  },[challenge]);
  return {expiry:time?remaining(challenge?.expiresAt,time):null,wait:time?remaining(challenge?.resendAfter,time):null};
}

function timeLeft(seconds:number) {
  return `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,"0")}`;
}

function verificationError(message:string) {
  return /invalid.*code|code.*(?:invalid|expired)|verification request/i.test(message);
}

function Feedback({error,notice}:{error:string;notice:string}) {
  return <>
    {error&&<p id="client-auth-error" className={styles.error} role="alert"><Icon name="alert" size={18}/><span>{error}</span></p>}
    {notice&&<p className={styles.success} role="status"><Icon name="success" size={18}/><span>{notice}</span></p>}
  </>;
}

function FormField({label,children,note,id}:{label:string;children:ReactNode;note?:string;id:string}) {
  return <div className={styles.field}>
    <label htmlFor={id}>{label}</label>
    {children}
    {note&&<small id={id+"-help"} className={styles.help}>{note}</small>}
  </div>;
}

function PasswordField({confirm=false,creating=false,forgot=false,invalid=false}:{confirm?:boolean;creating?:boolean;forgot?:boolean;invalid?:boolean}) {
  const [visible,setVisible]=useState(false);
  const id=confirm?"client-confirm-password":"client-password",label=confirm?"Confirm password":"Password";
  return <div className={styles.field}>
    <div className={styles.labelLine}>
      <label htmlFor={id}>{label}</label>
      {forgot&&<Link href="/customer/reset" className={styles.link}>Forgot password?</Link>}
    </div>
    <div className={styles.password}>
      <input id={id} name={confirm?"confirmPassword":"password"} type={visible?"text":"password"}
        minLength={creating?12:undefined} maxLength={160} required
        aria-invalid={invalid||undefined} aria-describedby={invalid?"client-auth-error":creating&&!confirm?id+"-help":undefined}
        autoComplete={creating?"new-password":"current-password"}/>
      <button type="button" className={styles.reveal} aria-label={(visible?"Hide ":"Show ")+label.toLowerCase()}
        onClick={()=>setVisible(!visible)}>
        {visible?<EyeOff size={17} aria-hidden="true"/>:<Eye size={17} aria-hidden="true"/>}
        <span>{visible?"Hide":"Show"}</span>
      </button>
    </div>
    {creating&&!confirm&&<small id={id+"-help"} className={styles.help}>Use at least 12 characters.</small>}
  </div>;
}

function CodeField({invalid=false}:{invalid?:boolean}) {
  return <FormField label="Verification code" id="client-email-code" note="Enter all six digits.">
    <input id="client-email-code" name="code" className={styles.code} inputMode="numeric"
      autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required
      aria-invalid={invalid||undefined} aria-describedby={invalid?"client-email-code-help client-auth-error":"client-email-code-help"}/>
  </FormField>;
}

function ChallengeOptions({expiry,wait,pending,resend}:{expiry:number|null;wait:number|null;pending:Pending;resend:()=>void}) {
  const secondsUntilResend=wait??0;
  return <div className={styles.challengeOptions}>
    <button type="button" className={styles.linkButton} onClick={resend} disabled={!!pending||secondsUntilResend>0}>
      {pending==="resend"?"Sending another code…":secondsUntilResend>0?`Resend available in ${timeLeft(secondsUntilResend)}`:"Resend code"}
    </button>
    {expiry!==null&&<span className={styles.expiry} role={expiry===0?"status":undefined}>
      <Icon name="clock" size={15}/>{expiry===0?"Code window ended.":`Code expires in ${timeLeft(expiry)}`}
    </span>}
  </div>;
}

function AuthFrame({children,embedded,compact}:{children:ReactNode;embedded:boolean;compact:boolean}) {
  const Content=embedded?"div":"main";
  return <div className={`${styles.frame}${embedded?" "+styles.embedded:""}`} data-compact={compact||undefined}>
    <Content className={styles.content}>
      {!embedded&&<header className={styles.header}><Brand/><Link href="/contact" className={styles.support}>Client support <Icon name="external" size={15}/></Link></header>}
      <div className={styles.formRegion}>{children}</div>
      <footer className={styles.footer}>
        <span><Icon name="shield" size={16}/> Private account access</span>
        {embedded?<Link href="/contact" className={styles.link}>Contact Walshken</Link>:<span>© {new Date().getUTCFullYear()} Walshken Immigration</span>}
      </footer>
    </Content>
    <aside className={styles.cover} aria-label="Walshken Immigration">
      <div className={styles.coverImage}/>
      <div className={styles.coverCaption}>
        <span className={styles.captionLabel}>WALSHKEN IMMIGRATION</span>
        <p>Client case services</p>
      </div>
    </aside>
  </div>;
}

export function ClientAccess({mode:initial,emailAvailable=true,legacy=false,accountAvailable=true,passwordChanged=false,unavailableMessage="Customer access is temporarily unavailable."}:{
  mode:Mode; emailAvailable?:boolean; legacy?:boolean; accountAvailable?:boolean; passwordChanged?:boolean; unavailableMessage?:string;
}) {
  const [mode,setMode]=useState(initial),[challenge,setChallenge]=useState<Challenge|null>(null);
  const [email,setEmail]=useState(""),[name,setName]=useState(""),[pending,setPending]=useState<Pending>(null);
  const [notice,setNotice]=useState(passwordChanged?"Password updated. Sign in with your new password.":""),[error,setError]=useState("");
  const [mfaRequired,setMfaRequired]=useState(false),[ready,setReady]=useState(false),[navigating,setNavigating]=useState(false);
  const heading=useRef<HTMLHeadingElement>(null),priorMode=useRef(mode),inFlight=useRef(false);
  const {expiry,wait}=useChallengeTiming(challenge);
  const challengeForm=mode==="verify"||mode==="reset-code",creating=mode==="register"||mode==="reset-code";
  const formUnavailable=!accountAvailable||!legacy&&!emailAvailable&&(mode==="register"||mode==="reset");
  const config=screens[mode],legacyRegistration=legacy&&mode==="register";
  const pendingLabel=navigating?"Opening your portal…":pending==="submit"?legacyRegistration?"Creating account…":config.pending:legacyRegistration?"Create account":config.action;
  const description=legacy?legacyRegistration?"Create an account to send a request and track its progress.":"Sign in to view your requests and their progress.":config.description;
  useEffect(()=>setReady(true),[]);
  useEffect(()=>{
    if(priorMode.current!==mode)heading.current?.focus();
    priorMode.current=mode;
  },[mode]);

  async function handle(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!ready||inFlight.current||navigating||formUnavailable||challengeForm&&!challenge)return;
    setNotice("");setError("");
    const form=Object.fromEntries(new FormData(event.currentTarget));
    if(creating&&form.password!==form.confirmPassword){setError("The passwords must match.");return;}
    inFlight.current=true;setPending("submit");
    try{
      const reply=await clientRequest<AccessReply>("/api/customer/"+config.endpoint,{...form,...(challengeForm?{challengeId:challenge!.id}:{})});
      if(mode==="login"||mode==="verify"||legacy&&mode==="register"){
        if(mode==="verify")setNotice("Email verified. Opening your portal…");
        setNavigating(true);window.location.assign("/customer");return;
      }
      if(mode==="reset-code"){
        setChallenge(null);setMode("login");setNotice(reply.message||"Password updated. Sign in with your new password.");return;
      }
      setChallenge(nextChallenge(reply));setEmail(String(form.email??""));setName(String(form.name??""));
      setMode(mode==="reset"?"reset-code":"verify");
      setNotice(reply.message??"Check your email for the next step.");
    } catch(problem){
      const failure=problem as Error&{status?:number};
      if(mode==="login"&&failure.status===428)setMfaRequired(true);
      setError(failure.message);
    } finally{inFlight.current=false;setPending(null);}
  }

  async function resend(){
    if(!ready||inFlight.current||!challenge||(wait??0)>0)return;
    inFlight.current=true;setPending("resend");setNotice("");setError("");
    try{
      const reply=await clientRequest<AccessReply>("/api/customer/resend",{challengeId:challenge.id});
      setChallenge(nextChallenge(reply));
      setNotice(reply.message??"Check your email for the next step.");
    }catch(problem){setError((problem as Error).message);}
    finally{inFlight.current=false;setPending(null);}
  }

  function changeAddress(){
    if(inFlight.current)return;
    setMode(mode==="verify"?"register":"reset");setChallenge(null);setNotice("");setError("");
  }

  return <AuthFrame embedded={legacy} compact={creating}>
    <section className={styles.panel} aria-labelledby="client-access-heading">
      <p className={styles.eyebrow}>CLIENT PORTAL</p>
      <h1 id="client-access-heading" tabIndex={-1} ref={heading}>{config.title}</h1>
      {formUnavailable?<div className={styles.unavailable}>
        <p role="status"><Icon name="alert" size={18}/><span>{!accountAvailable?unavailableMessage:mode==="register"?"Online account registration is temporarily unavailable.":"Online password reset is temporarily unavailable."}</span></p>
        <Link className={styles.primary} href="/contact">Contact Walshken <Icon name="right" size={18}/></Link>
      </div>:<>
        <p className={styles.intro}>{description}</p>
        {challengeForm&&email&&<div className={styles.address}><Icon name="mail" size={17}/><span>{email}</span><button type="button" className={styles.linkButton} onClick={changeAddress} disabled={!!pending||navigating}>Change email</button></div>}
        <form method="post" className={styles.form} key={mode} onSubmit={handle} aria-busy={!!pending||navigating}>
          {mode==="register"&&<FormField id="client-name" label="Full legal name">
            <input id="client-name" name="name" defaultValue={name} autoComplete="name" maxLength={100} required/>
          </FormField>}
          {!challengeForm&&<FormField id="client-email" label="Email address">
            <input id="client-email" type="email" name="email" autoComplete="username" autoCapitalize="none"
              spellCheck={false} defaultValue={email} required maxLength={254}/>
          </FormField>}
          {challengeForm&&<CodeField invalid={verificationError(error)}/>}
          {(mode==="login"||creating)&&<PasswordField creating={creating} forgot={mode==="login"&&!legacy}/>}
          {mode==="login"&&mfaRequired&&<FormField id="client-mfa-code" label="Authenticator or recovery code" note="Use the code from your authenticator app or an unused recovery code.">
            <input id="client-mfa-code" name="mfaCode" autoComplete="one-time-code" maxLength={24} required autoFocus aria-describedby="client-mfa-code-help"/>
          </FormField>}
          {creating&&<PasswordField creating confirm invalid={error==="The passwords must match."}/>}
          <Feedback error={error} notice={notice}/>
          <button className={styles.primary} type="submit" disabled={!ready||!!pending||navigating||challengeForm&&!challenge}>
            <span>{pendingLabel}</span>{pending==="submit"||navigating?<i className={styles.spinner} aria-hidden="true"/>:<Icon name="right" size={18}/>}
          </button>
        </form>
        {challengeForm&&challenge&&<ChallengeOptions expiry={expiry} wait={wait} pending={pending} resend={()=>void resend()}/>}
      </>}
      <div className={styles.switch}>
        {mode==="login"?<><span>New to Walshken?</span><Link href="/customer/sign-up" className={styles.link}>Create an account</Link>
          {legacy&&<Link href="/contact" className={styles.link}>Need help signing in?</Link>}</>
          :<Link href="/customer/sign-in" className={styles.link}><Icon name="left" size={15}/> Back to sign in</Link>}
      </div>
    </section>
  </AuthFrame>;
}

export function ClientExistingVerification({email,done}:{email:string;done:()=>void}){
  const [challenge,setChallenge]=useState<Challenge|null>(null),[pending,setPending]=useState<Pending>(null);
  const [error,setError]=useState(""),[notice,setNotice]=useState("");
  const {expiry,wait}=useChallengeTiming(challenge),inFlight=useRef(false);
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(inFlight.current)return;
    const code=new FormData(event.currentTarget).get("code");
    inFlight.current=true;setPending("submit");setError("");setNotice("");
    try{
      if(challenge){await clientRequest("/api/customer/verify",{challengeId:challenge.id,code});done();}
      else {
        const reply=await clientRequest<AccessReply>("/api/customer/verification",{});
        if(reply.verified){done();return;}
        setChallenge(nextChallenge(reply));setNotice(reply.message??"Check your email for the next step.");
      }
    }catch(problem){setError((problem as Error).message);}
    finally{inFlight.current=false;setPending(null);}
  }
  async function resend(){
    if(!challenge||inFlight.current||(wait??0)>0)return;
    inFlight.current=true;setPending("resend");setError("");setNotice("");
    try{
      const reply=await clientRequest<AccessReply>("/api/customer/resend",{challengeId:challenge.id});
      setChallenge(nextChallenge(reply));setNotice(reply.message??"Check your email for the next step.");
    }catch(problem){setError((problem as Error).message);}
    finally{inFlight.current=false;setPending(null);}
  }
  return <section className={styles.inlinePanel} aria-labelledby="client-existing-verify">
    <p className={styles.eyebrow}>ACCOUNT SECURITY</p>
    <h2 id="client-existing-verify">Verify your email to continue.</h2>
    <p className={styles.intro}>{challenge?"Enter the six-digit verification code sent to ":"We’ll send a verification code to "}<strong>{email}</strong>.</p>
    <form method="post" className={styles.form} onSubmit={submit} aria-busy={!!pending}>
      {challenge&&<CodeField invalid={verificationError(error)}/>}
      <Feedback error={error} notice={notice}/>
      <button type="submit" className={styles.primary} disabled={!!pending}>
        {pending==="submit"?challenge?"Verifying…":"Sending code…":challenge?"Verify email":"Send verification code"}
        {pending==="submit"?<i className={styles.spinner} aria-hidden="true"/>:<Icon name="right" size={18}/>}
      </button>
    </form>
    {challenge&&<ChallengeOptions expiry={expiry} wait={wait} pending={pending} resend={()=>void resend()}/>}
  </section>;
}
