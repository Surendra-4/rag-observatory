import { MetricsPanel } from "@/components/dashboard/MetricsPanel";
import { UserStatsPanel } from "@/components/dashboard/UserStatsPanel";
import { PageHeader } from "@/components/ui/Page";

export const metadata = { title: "Dashboard" };

export default function DashboardPage() {
  return (
    <>
      <PageHeader title="Dashboard" description="What you have done, and how this server is doing." />
      <div className="space-y-6">
        <UserStatsPanel />
        <MetricsPanel />
      </div>
    </>
  );
}
