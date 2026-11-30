import { communicationGovernanceEnabled, directPeers, unitMember, visibleInCommunicationDirectory } from "./communication-access";
import { all, canSuper, type Actor, type Db } from "./server";

type Person = { id: string; name: string; title: string; employee_no: string; department: string | null };

export async function staffDirectoryPeople(db: Db, actor: Actor, query: string, limit: number, target = "") {
  if (actor.role === "guest") return [];
  const governed = communicationGovernanceEnabled();
  const peers = governed ? directPeers(actor) : {
    sql: "(?=1 OR e.id=? OR (e.department_id IS NOT NULL AND e.department_id=?) OR e.manager_id=? OR e.id=?)",
    args: [canSuper(actor) ? 1 : 0, actor.id, actor.department_id, actor.id, actor.manager_id],
  };
  const departments = governed ? unitMember("e", "d") : "e.department_id=d.id";
  return all<Person>(db, `SELECT e.id,e.name,e.title,e.employee_no,department.names AS department
    FROM employees e CROSS JOIN LATERAL (
      SELECT string_agg(d.name, ', ' ORDER BY d.name) AS names FROM units d
      WHERE d.org_id=e.org_id AND d.kind='Department' AND (${departments})
    ) department
    WHERE e.org_id=? AND e.status='Active' AND e.employment_status<>'Ended' AND e.role<>'guest'
      AND (${peers.sql}) ${governed ? `AND (${visibleInCommunicationDirectory()})` : ""}
      AND (?='' OR e.id=?) AND (?='' OR strpos(lower(concat_ws(' ',e.name,e.title,e.employee_no,department.names)),lower(?))>0)
    ORDER BY lower(e.name),e.id LIMIT ?`, actor.org_id, ...peers.args, target, target, query, query, limit);
}
