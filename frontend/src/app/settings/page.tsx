import { SettingsDashboard } from "@/components/settings/SettingsDashboard";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/settings", title: "Settings" });

export default function SettingsPage() {
  return <SettingsDashboard />;
}
