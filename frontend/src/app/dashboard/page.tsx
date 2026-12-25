import { DashboardHeader } from "@/components/dashboard/DashboardHeader";
import { MetricsPanel } from "@/components/dashboard/MetricsPanel";
import { UserStatsPanel } from "@/components/dashboard/UserStatsPanel";

export const metadata = { title: "Dashboard" };

export default function DashboardPage() {
  return (
    <>
      <DashboardHeader />
      <UserStatsPanel />
      <MetricsPanel />
    </>
  );
}
