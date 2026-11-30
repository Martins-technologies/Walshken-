"use client";

import { useState } from "react";
import { Icon } from "./brand";
import { Empty, initials, Panel, value, type RecordRow } from "./ui";
import styles from "./staff-directory.module.css";

export type StaffDirectoryData = { query: string; page: number; hasMore: boolean; canMessage: boolean };

function directoryURL(query: string, page = 1, employee = "") {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (page > 1) params.set("page", String(page));
  if (employee) params.set("employee", employee);
  return "/staff/directory" + (params.size ? "?" + params : "");
}

function Portrait({ person }: { person: RecordRow }) {
  const [failed, setFailed] = useState(false);
  const photo = Boolean(person.has_photo) && !failed;
  return <span className={styles.portrait} aria-hidden="true">
    {photo
      ? <img src={"/api/workspace/view/directory?" + new URLSearchParams({ photo: value(person,"id") })}
          alt="" loading="lazy" onError={() => setFailed(true)}/>
      : initials(value(person,"name"))}
  </span>;
}

export function StaffDirectory({ rows, data, target }: { rows: RecordRow[]; data: StaffDirectoryData; target: boolean }) {
  if (target) {
    const [person] = rows;
    return <Panel title="Employee profile" action={<a className="btn btn-outline btn-small" href={directoryURL(data.query,data.page)}>
      <Icon name="left" size={16}/> Directory
    </a>}>
      {!person
        ? <Empty icon="users" title="Profile unavailable" body="This employee may no longer be in your directory."/>
        : <article className={styles.profile}>
          <Portrait key={value(person,"id")} person={person}/>
          <div className={styles.profileCopy}>
            <h3>{person.name}</h3>
            {person.title && <p>{person.title}</p>}
            {(person.department || person.employee_no) && <dl>
              {person.department && <><dt>Department</dt><dd>{person.department}</dd></>}
              {person.employee_no && <><dt>Employee ID</dt><dd>{person.employee_no}</dd></>}
            </dl>}
          </div>
          {data.canMessage && <a className="btn btn-blue" href={"/staff/messages?" + new URLSearchParams({ recipient: value(person,"id") })}>
            <Icon name="message" size={17}/> Message
          </a>}
        </article>}
    </Panel>;
  }

  return <Panel title="People in your workspace">
    <form className={styles.search} action="/staff/directory" method="get">
      <label>
        <span className="sr-only">Search employees</span>
        <Icon name="search" size={18}/>
        <input type="search" name="q" defaultValue={data.query} maxLength={100} placeholder="Name, job title, department, team or project"/>
      </label>
      <button className="btn btn-blue" type="submit">Search</button>
      {data.query && <a className="btn btn-outline" href="/staff/directory">Clear</a>}
    </form>
    {rows.length > 0 ? <ul className={styles.people}>
      {rows.map(person => <li key={value(person,"id")}>
        <a href={directoryURL(data.query,data.page,value(person,"id"))}>
          <Portrait person={person}/>
          <span className={styles.personCopy}>
            <strong>{person.name}</strong>
            {person.title && <small>{person.title}</small>}
            {person.department && <small>{person.department}</small>}
          </span>
          <Icon name="right" size={16}/>
        </a>
      </li>)}
    </ul> : <Empty icon="users" title={data.query ? "No people found" : "No teammates in your scope"}
      body={data.query ? "Try a different search." : "People you have permission to discover will appear here."}/>}
    {(data.page > 1 || data.hasMore) && <nav className={styles.pagination} aria-label="People pages">
      {data.page > 1 && <a className="btn btn-outline btn-small" href={directoryURL(data.query,data.page - 1)}>Previous</a>}
      <span>Page {data.page}</span>
      {data.hasMore && <a className="btn btn-outline btn-small" href={directoryURL(data.query,data.page + 1)}>Next</a>}
    </nav>}
  </Panel>;
}
