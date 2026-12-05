import { clientPortalEnabled } from "@/lib/walshken/client-feature";
import { previewDatabasePaused } from "@/lib/walshken/preview-database";
import { ClientAccess } from "@/components/walshken/client-access";
import { PublicShell } from "@/components/walshken/public-shell";
import "@/components/walshken/client-portal.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function CustomerLayout({ children }: { children: ReactNode }) {
  if (previewDatabasePaused()) return <ClientAccess mode="login" accountAvailable={false}
    unavailableMessage="Client sign-in and casework are paused until an isolated Preview database is available."/>;
  if (clientPortalEnabled()) return children;
  return <PublicShell>{children}</PublicShell>;
}
