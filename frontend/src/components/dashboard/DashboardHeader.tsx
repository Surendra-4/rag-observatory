"use client";

import { PageHeader } from "@/components/ui/Page";
import { useAuth } from "@/lib/auth/AuthContext";

/** Under what someone has done, the admin also has how the server is doing. */
export function DashboardHeader() {
  const isAdmin = useAuth().user?.is_admin ?? false;
  return <PageHeader title="Dashboard" description={isAdmin ? "What you have done here, and how the server is doing." : "What you have done here."} />;
}
