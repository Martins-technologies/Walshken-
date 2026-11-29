import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { workspaceDatabase } from "@/lib/walshken/database";
import { customerFor, customerToken } from "@/lib/walshken/customer";
import { clientPortalEnabled } from "@/lib/walshken/client-feature";
import { Brand, Icon } from "./brand";
import "./client-portal.css";
import { CustomerForm } from "./customer-form";
import { ClientAccess } from "./client-access";

async function pageSession() {
  const db = workspaceDatabase();
  const token = customerToken((await headers()).get("cookie"));
  return { db, customer: db ? await customerFor(db, token) : null };
}

export async function requireCustomerPage() {
  const { db, customer } = await pageSession();
  if (!db || !customer) redirect("/customer/sign-in");
  return { db, customer };
}

export async function CustomerAccess({ mode, changed = false }: { mode: "sign-in" | "sign-up"; changed?: boolean }) {
  const { db, customer } = await pageSession();
  if (customer) redirect("/customer");
  return <ClientAccess mode={mode==="sign-up"?"register":"login"} legacy accountAvailable={Boolean(db)} passwordChanged={changed}/>;
}

const pages = [
  { key: "requests", href: "/customer", label: "My requests", icon: "list" },
  { key: "new", href: "/customer/requests/new", label: "New request", icon: "plus" },
  { key: "profile", href: "/customer/profile", label: "Profile", icon: "user" },
] as const;

export function CustomerDashboard({ current, title, description, children }: {
  current: (typeof pages)[number]["key"]; title: string; description: string; children: ReactNode;
}) {
  const portal = clientPortalEnabled();
  return <div className={portal?"customer-area client-legacy-area":"customer-area"}>
    {portal&&<header className="client-legacy-bar"><div className="public-wrap"><Brand href="/customer"/><Link href="/customer/cases"><Icon name="left" size={16}/> My cases</Link></div></header>}
    <div className="public-wrap customer-area-grid">
      <aside className="customer-sidebar">
        <nav aria-label="Customer account">
          {pages.map(({ key, href, label, icon }) => <Link key={key} href={portal&&key==="requests"?"/customer?legacy=1":href} aria-current={key === current ? "page" : undefined}>
            <Icon name={icon} size={17}/>{label}
          </Link>)}
        </nav>
        <CustomerForm action="sign-out" label="Sign out" to="/customer/sign-in" compact/>
      </aside>
      <div className="customer-main">
        <header className="customer-heading"><h1>{title}</h1><p>{description}</p></header>
        {children}
      </div>
    </div>
  </div>;
}
