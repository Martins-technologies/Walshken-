"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { browserAppointmentZone, formatAppointmentTime } from "@/lib/walshken/client-appointment-time";
import { Icon } from "./brand";
import { clientRequest } from "./client-access";
import type { Appointment, Schedule, Slot } from "./client-appointments";
import styles from "./client-appointment-experience.module.css";

const endpoint = "/api/client-appointments/client";
const dayMs = 86_400_000;
const iana = (zone:string) => {
  try { return new Intl.DateTimeFormat("en",{timeZone:zone}).resolvedOptions().timeZone; }
  catch { return null; }
};
const dateAt = (key:string) => new Date(`${key}T12:00:00.000Z`);
function localDateKey(value:string|Date,timeZone:string) {
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(value));
  return ["year","month","day"].map(field=>parts.find(part=>part.type===field)?.value).join("-");
}
function monthDate(value:string,offset=0) {
  const day=dateAt(value);
  return new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth()+offset,1,12));
}
const dayLabel=(day:string)=>new Intl.DateTimeFormat(undefined,{dateStyle:"full",timeZone:"UTC"}).format(dateAt(day));
const clock=(instant:string,zone:string)=>new Intl.DateTimeFormat(undefined,{timeZone:zone,timeStyle:"short"}).format(new Date(instant));
const appointmentWhen=(item:Slot|Appointment,zone:string)=>formatAppointmentTime(item.startsAt,item.endsAt,zone);
const calendarHref=(caseId:string,appointment:string)=>`${endpoint}?case=${encodeURIComponent(caseId)}&appointment=${encodeURIComponent(appointment)}&view=calendar`;
const modeIcon=(mode:Appointment["mode"])=>mode==="Video"?"video":"phone";
const dateShort=(instant:string,zone:string,part:"month"|"day")=>new Intl.DateTimeFormat(undefined,{timeZone:zone,[part]:part==="month"?"short":"numeric"}).format(new Date(instant));

function DateTile({instant,zone}:{instant:string;zone:string}) {
  return <time className={styles.dateTile} dateTime={instant} aria-hidden="true"><span>{dateShort(instant,zone,"month")}</span><strong>{dateShort(instant,zone,"day")}</strong></time>;
}

function EmptySchedule({title,children}:{title:string;children?:ReactNode}) {
  return <div className={styles.empty}><span className={styles.emptyIcon}><Icon name="calendar" size={21}/></span><div><strong>{title}</strong>{children&&<p>{children}</p>}</div></div>;
}

function LoadingSchedule({label}:{label:string}) {
  return <div className={styles.loading} role="status"><span className={styles.skeleton} aria-hidden="true"/><span>{label}</span></div>;
}

function Timezone({value,onChange}:{value:string;onChange:(zone:string)=>void}) {
  const [editing,setEditing]=useState(false),[draft,setDraft]=useState(value);
  const [invalid,setInvalid]=useState(false);
  const toggle=useRef<HTMLButtonElement>(null);
  const optionsId="appointment-display-zones";
  const defaults=["UTC","America/Toronto","America/Vancouver","America/Edmonton","Europe/Paris","Asia/Karachi","Asia/Kolkata","Asia/Dubai"];
  const zones=typeof Intl.supportedValuesOf==="function"?Intl.supportedValuesOf("timeZone"):defaults;
  function change(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!iana(draft)){setInvalid(true);return;}
    onChange(draft);dismiss();
  }
  function dismiss(){setInvalid(false);setEditing(false);toggle.current?.focus();}
  return <div className={styles.timezone}>
    <button className={styles.zoneButton} ref={toggle} type="button" aria-expanded={editing} aria-controls="appointment-timezone-form"
      onClick={()=>{setDraft(value);setInvalid(false);setEditing(current=>!current);}}>
      <Icon name="globe" size={16}/><span><small>Displaying in</small><strong>{value.replaceAll("_"," ")}</strong></span><Icon name="down" size={15}/>
    </button>
    {editing&&<form className={styles.zoneForm} method="post" id="appointment-timezone-form" onSubmit={change} onKeyDown={event=>{if(event.key==="Escape")dismiss();}}>
      <div><label htmlFor="appointment-display-zone">Display time zone</label>
        <input id="appointment-display-zone" list={optionsId} value={draft} onChange={event=>{setDraft(event.target.value);setInvalid(false);}}
          required autoComplete="off" maxLength={70} placeholder="America/Toronto" aria-invalid={invalid||undefined} aria-describedby={invalid?"appointment-zone-error":undefined}/>
        <datalist id={optionsId}>{[...new Set([...defaults,...zones])].map(zone=><option key={zone} value={zone}/>)}</datalist>
        {invalid&&<p className={styles.zoneError} role="alert" id="appointment-zone-error">Choose a valid time zone, such as America/Toronto.</p>}
      </div><button className={styles.smallButton} type="submit">Apply</button>
    </form>}
  </div>;
}

function AppointmentCalendar({days,selectedDate,setDate}:{days:Map<string,Slot[]>;selectedDate:string;setDate:(day:string)=>void}) {
  const [focusedMonth,setFocusedMonth]=useState("");
  const dates=[...days.keys()].sort();
  if (!dates.length) return null;
  const months=[...new Set(dates.map(date=>date.slice(0,7)))];
  const activeMonth=(months.includes(focusedMonth)?focusedMonth:selectedDate.slice(0,7))||months[0];
  const monthIndex=months.indexOf(activeMonth);
  const month=monthDate(`${activeMonth}-01`);
  const start=month.getTime()-((month.getUTCDay()+6)%7)*dayMs;
  const end=monthDate(`${activeMonth}-01`,1).getTime();
  const datesInGrid=Math.ceil(((end-start)/dayMs)/7)*7;
  const labels=Array.from({length:7},(_,index)=>new Intl.DateTimeFormat(undefined,{weekday:"short",timeZone:"UTC"}).format(new Date(Date.UTC(2024,0,1+index))));
  const monthLabel=new Intl.DateTimeFormat(undefined,{year:"numeric",month:"long",timeZone:"UTC"}).format(month);
  function move(offset:number){
    const next=months[monthIndex+offset];
    if(!next)return;
    setFocusedMonth(next);
    const firstInMonth=dates.find(value=>value.startsWith(next));
    if(firstInMonth)setDate(firstInMonth);
  }
  return <div className={styles.calendar}>
    <header className={styles.monthBar}><strong aria-live="polite">{monthLabel}</strong><div>
      <button aria-label="Previous available month" className={styles.squareButton} type="button" disabled={monthIndex<=0} onClick={()=>move(-1)}><Icon name="previous" size={17}/></button>
      <button aria-label="Next available month" className={styles.squareButton} type="button" disabled={monthIndex>=months.length-1} onClick={()=>move(1)}><Icon name="next" size={17}/></button>
    </div></header>
    <table className={styles.calendarGrid} aria-label={`Availability for ${monthLabel}`}><thead><tr>{labels.map((value,index)=><th key={index} scope="col">{value}</th>)}</tr></thead>
    <tbody>{Array.from({length:datesInGrid/7},(_,row)=><tr key={row}>{Array.from({length:7},(_,column)=>{
      const date=new Date(start+(row*7+column)*dayMs), key=date.toISOString().slice(0,10);
      if (!key.startsWith(activeMonth)) return <td className={styles.outsideMonth} key={key}/>;
      const slots=days.get(key);
      return <td key={key}>{slots?<button type="button" className={styles.availableDay} aria-pressed={selectedDate===key}
        aria-label={`${dayLabel(key)}, ${slots.length} available ${slots.length===1?"time":"times"}`} onClick={()=>{setFocusedMonth(activeMonth);setDate(key);}}>
        {date.getUTCDate()}</button>:<span className={styles.unavailableDay}>{date.getUTCDate()}</span>}</td>;
    })}</tr>)}</tbody></table>
    <div className={styles.legend}><i aria-hidden="true"/> Available day</div>
  </div>;
}

type Confirmation={type:"book";slot:Slot}|{type:"reschedule";slot:Slot;appointment:Appointment}|{type:"cancel";appointment:Appointment};

function AppointmentReview({request,zone,representative,pending,error,onDismiss,onConfirm}:{
  request:Confirmation;zone:string;representative:string|null;pending:boolean;error:string;onDismiss:()=>void;onConfirm:()=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const node=dialog.current;
    if(!node)return;
    const trigger=document.activeElement;
    node.showModal();
    return ()=>{
      if(node.open)node.close();
      if(trigger instanceof HTMLElement&&trigger.isConnected&&!trigger.closest("[inert]"))trigger.focus({preventScroll:true});
    };
  },[]);
  const cancelling=request.type==="cancel", moving=request.type==="reschedule";
  const item=cancelling?request.appointment:request.slot;
  return <dialog className={styles.dialog} ref={dialog} aria-labelledby="appointment-review-title"
    onCancel={event=>{event.preventDefault();if(!pending)onDismiss();}}>
    <header><span className={styles.emptyIcon}><Icon name={cancelling?"calendar":modeIcon(item.mode)} size={21}/></span>
      <button type="button" className={styles.squareButton} aria-label="Close appointment review" disabled={pending} onClick={onDismiss}><Icon name="close" size={18}/></button></header>
    <h2 id="appointment-review-title">{cancelling?"Cancel your appointment?":moving?"Review your new appointment time":"Review your consultation"}</h2>
    {cancelling?<p>You can book another consultation from the available times.</p>:moving?<p>Confirm the new time to reschedule your consultation.</p>:<p>Check the date, time and format before booking.</p>}
    <div className={styles.reviewDetails}>
      {moving&&<p><span>Current appointment</span><strong>{appointmentWhen(request.appointment,zone)}</strong></p>}
      <p><span>{moving?"New appointment":"Date and time"}</span><strong>{appointmentWhen(item,zone)}</strong><small>{zone.replaceAll("_"," ")}</small></p>
      <p><span>Consultation</span><strong>{(cancelling?request.appointment.representative:representative) ?? "Walshken case team"} · {item.mode} call</strong></p>
    </div>
    {error&&<p className={styles.error} role="alert">{error}</p>}
    <form className={styles.dialogActions} method="post" onSubmit={event=>{event.preventDefault();onConfirm();}}>
      <button type="button" className={styles.secondary} disabled={pending} onClick={onDismiss}>{cancelling?"Keep appointment":"Back to times"}</button>
      <button className={cancelling?styles.destructive:styles.primary} type="submit" disabled={pending}>
        {pending?"Saving…":cancelling?"Confirm cancellation":moving?"Confirm new time":"Confirm booking"}<Icon name={cancelling?"close":"check"} size={16}/>
      </button>
    </form>
  </dialog>;
}

function AppointmentRows({items,caseId,appointmentId,zone,canReschedule,pending,onJoin,onMove,onCancel}:{
  items:Appointment[];caseId:string;appointmentId?:string;zone:string;canReschedule:boolean;pending:boolean;
  onJoin:(item:Appointment)=>void;onMove:(item:Appointment)=>void;onCancel:(item:Appointment)=>void;
}){
  return <ul className={styles.appointmentRows}>{items.map(item=><li className={appointmentId===item.id?styles.highlight:undefined} id={`appointment-${item.id}`} key={item.id}>
    <div className={styles.appointmentMain}><DateTile instant={item.startsAt} zone={zone}/><div>
      <div className={styles.appointmentTitle}><strong>{appointmentWhen(item,zone)}</strong><span className={styles.state} data-status={item.status.toLowerCase()}>{item.status==="Booked"?"Confirmed":item.status}</span></div>
      <div className={styles.meta}><span><Icon name={modeIcon(item.mode)} size={15}/>{item.mode} call</span><span><Icon name="user" size={15}/>{item.representative}</span></div>
    </div></div>
    {(item.canJoin||item.status==="Booked"||item.canChange)&&<div className={styles.rowActions}>
      {item.canJoin&&<button type="button" className={styles.primary} disabled={pending} onClick={()=>onJoin(item)}>Open secure meeting <Icon name="external" size={16}/></button>}
      {item.status==="Booked"&&<a className={styles.actionLink} href={calendarHref(caseId,item.id)}><Icon name="calendar" size={16}/> Add to calendar</a>}
      {item.canChange&&<>
        <button type="button" className={styles.actionLink} disabled={pending||!canReschedule} onClick={()=>onMove(item)}><Icon name="clock" size={16}/> Reschedule</button>
        <button type="button" className={styles.actionLink} disabled={pending} onClick={()=>onCancel(item)}>Cancel appointment</button>
      </>}
    </div>}
  </li>)}</ul>;
}

export function ClientAppointmentCard({data,error,refresh,href}:{data:Schedule|null;error:string;refresh:()=>void;href:string}) {
  const [zone,setZone]=useState("UTC");
  useEffect(()=>setZone(browserAppointmentZone()),[]);
  const upcoming=data?.appointments[0];
  return <section className={styles.summary} aria-label="Next appointment"><header className={styles.summaryHeading}><h2>Appointments</h2>
    <Link className={styles.actionLink} href={href}>{upcoming?"View schedule":"Open appointments"} <Icon name="right" size={17}/></Link></header>
    {error ? <div className={styles.error} role="alert">Appointments could not be loaded. <button className={styles.actionLink} type="button" onClick={refresh}>Retry</button></div>
      : upcoming ? <div className={styles.summaryDetails}><DateTile instant={upcoming.startsAt} zone={zone}/>
        <div><strong>{appointmentWhen(upcoming,zone)}</strong><p>{upcoming.representative} · {upcoming.mode} call</p><span>{zone.replaceAll("_"," ")}</span></div>
      </div>:data?<EmptySchedule title="No upcoming appointments">Your next booked consultation will appear here.</EmptySchedule>:<LoadingSchedule label="Loading your next appointment…"/>}
  </section>;
}

export function ClientAppointmentExperience({caseId,appointmentId,data,loadError,refresh,masked}:{
  caseId:string;appointmentId?:string;data:Schedule|null;loadError:string;refresh:()=>void;masked:boolean;
}) {
  const [zone,setZone]=useState("UTC"),[day,setDay]=useState(""),[slotId,setSlotId]=useState("");
  const [moving,setMoving]=useState<Appointment|null>(null),[confirmation,setConfirmation]=useState<Confirmation|null>(null);
  const [pending,setPending]=useState(false),[failure,setFailure]=useState(""),[notice,setNotice]=useState("");
  const operation=useRef(false),booking=useRef<HTMLElement>(null);
  useEffect(()=>setZone(browserAppointmentZone()),[]);
  const showAppointment=Boolean(appointmentId&&data?.appointments.some(item=>item.id===appointmentId));
  useEffect(()=>{
    if(showAppointment) document.getElementById(`appointment-${appointmentId}`)?.scrollIntoView({block:"nearest"});
  },[appointmentId,showAppointment]);

  const upcoming=data?.appointments.filter(item=>item.status==="Booked")??[];
  const history=data?.appointments.filter(item=>item.status!=="Booked")??[];
  const days=new Map<string,Slot[]>();
  for (const slot of data?.slots??[]) {
    if(slot.occupied)continue;
    const key=localDateKey(slot.startsAt,zone),times=days.get(key)??[];
    times.push(slot);
    days.set(key,times);
  }
  const availableDays=[...days.keys()].sort();
  const visibleDay=days.has(day)?day:availableDays.find(value=>value.startsWith(day.slice(0,7)))??availableDays[0]??"";
  const visibleSlots=days.get(visibleDay)??[];
  const chosenSlot=visibleSlots.find(slot=>slot.id===slotId);
  const chooseDay=(next:string)=>{setDay(next);setSlotId("");};
  const closeReview=()=>{setConfirmation(null);setFailure("");};

  async function post(action:"book"|"reschedule"|"cancel"|"join",fields:Record<string,unknown>) {
    if (operation.current)return;
    operation.current=true;setPending(true);setFailure("");setNotice("");
    try {
      const result=await clientRequest<{href?:string}>(endpoint,{case:caseId,...fields,action});
      if(action==="join"){
        if(!result.href||!/^\/customer\/contact\?case=[a-z0-9.%_-]+$/i.test(result.href))throw new Error("The secure meeting link could not be opened.");
        window.location.assign(result.href);
        return;
      }
      const text={book:"Your consultation is booked.",reschedule:"Your consultation has been rescheduled.",cancel:"Your appointment has been cancelled."};
      setNotice(text[action]);closeReview();setMoving(null);setSlotId("");
    } catch (error) {
      setFailure((error as Error).message);
    } finally {
      operation.current=false;setPending(false);refresh();
    }
  }

  const target=(item:Appointment)=>({appointment:item.id,revision:item.revision});
  function confirm(){
    if (!confirmation)return;
    if(confirmation.type==="cancel")void post("cancel",target(confirmation.appointment));
    else if(confirmation.type==="reschedule")void post("reschedule",{...target(confirmation.appointment),slot:confirmation.slot.id});
    else void post("book",{slot:confirmation.slot.id});
  }

  const rowProps={caseId,appointmentId,zone,pending,canReschedule:days.size>0,
    onJoin:(item:Appointment)=>void post("join",target(item)),
    onMove:(item:Appointment)=>{setMoving(item);setSlotId("");setFailure("");booking.current?.scrollIntoView({block:"nearest"});booking.current?.focus({preventScroll:true});},
    onCancel:(item:Appointment)=>{setFailure("");setConfirmation({type:"cancel",appointment:item});}};
  return <div className={styles.page}>
    {loadError&&<div className={styles.error} role="alert">{loadError} <button type="button" className={styles.actionLink} onClick={refresh}>Retry</button></div>}
    {failure&&!confirmation&&<p className={styles.error} role="alert">{failure}</p>}
    {notice&&<p className={styles.success} role="status"><Icon name="check" size={19}/>{notice}</p>}
    {!data&&!loadError&&<LoadingSchedule label="Loading your appointment schedule…"/>}
    {data&&<>
      <section className={styles.panel}>
        <header className={styles.heading}><div><h2>Upcoming consultations</h2>
          <p>{data.representative?`Appointments with ${data.representative}.`:"Your case team will confirm when consultation booking opens."}</p></div>
          <Timezone value={zone} onChange={next=>{setZone(next);setDay("");setSlotId("");}}/>
        </header>
        {upcoming.length?<AppointmentRows items={upcoming} {...rowProps}/>:<EmptySchedule title="You have no consultations booked">
          {data.canSchedule?"Choose an available date below to schedule a consultation.":"Consultations will appear here once booked."}
        </EmptySchedule>}
        {upcoming.some(item=>!item.canJoin)&&<div className={styles.joinNote}><Icon name="lock" size={16}/><p>The secure meeting opens 10 minutes before the appointment.</p></div>}
      </section>

      {data.canSchedule&&<section ref={booking} className={styles.panel} id="appointment-booking" tabIndex={-1} aria-labelledby="appointment-booking-title">
        <header className={styles.heading}><div><h2 id="appointment-booking-title">{moving?"Reschedule consultation":"Book a consultation"}</h2>
          <p>{moving?`Current appointment · ${appointmentWhen(moving,zone)}`:"Choose an available day and time."}</p></div>
          {moving&&<button type="button" className={styles.actionLink} onClick={()=>{setMoving(null);setSlotId("");}}>Keep current time</button>}
        </header>
        {days.size?<div className={styles.booking}>
          <AppointmentCalendar key={zone} days={days} selectedDate={visibleDay} setDate={chooseDay}/>
          <form className={styles.timeForm} method="post" onSubmit={event=>{
            event.preventDefault();if(!chosenSlot)return;setFailure("");
            setConfirmation(moving?{type:"reschedule",slot:chosenSlot,appointment:moving}:{type:"book",slot:chosenSlot});
          }}>
            <fieldset><legend>{visibleDay?dayLabel(visibleDay):"Available times"}</legend><p className={styles.timeCaption}>{zone.replaceAll("_"," ")}</p>
              <div className={styles.slotList}>{visibleSlots.map(slot=><label key={slot.id} className={styles.slot}>
                <input name="appointment-slot" type="radio" value={slot.id} checked={slotId===slot.id} onChange={()=>setSlotId(slot.id)} required/>
                <span><strong>{clock(slot.startsAt,zone)} – {clock(slot.endsAt,zone)}</strong><small><Icon name={modeIcon(slot.mode)} size={15}/> {slot.mode} call</small></span>
              </label>)}</div>
            </fieldset>
            <button className={styles.primary} type="submit" disabled={pending||!chosenSlot}>{moving?"Review new time":"Review booking"} <Icon name="right" size={17}/></button>
          </form>
        </div>:<EmptySchedule title="No times available">Check back for new times or contact your case team.</EmptySchedule>}
      </section>}

      <section className={styles.panel}>
        <header className={styles.heading}><div><h2>Appointment history</h2><p>Past and cancelled consultations.</p></div></header>
        {history.length?<AppointmentRows items={history} {...rowProps}/>:<EmptySchedule title="No past appointments"/>}
      </section>
    </>}
    {confirmation&&!masked&&<AppointmentReview request={confirmation} zone={zone} representative={data?.representative??null} pending={pending} error={failure} onDismiss={closeReview} onConfirm={confirm}/>}
  </div>;
}
