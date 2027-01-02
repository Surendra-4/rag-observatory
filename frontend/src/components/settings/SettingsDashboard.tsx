"use client";

import Link from "next/link";
import { Helped } from "@/components/learn/words";
import { Note } from "@/components/ui/Note";
import { PageHeader } from "@/components/ui/Page";
import { TabPanel, Tabs } from "@/components/ui/Tabs";
import { useAuth } from "@/lib/auth/AuthContext";
import { useSetup } from "@/lib/hooks/useSetup";
import { useHasPipelines } from "@/lib/serverSays";
import { ChatModelState } from "./ChatModelState";
import { ModelsTab } from "./ModelsTab";
import { RetrievalTab } from "./RetrievalTab";
import { GROUPS, ServerSetup } from "./ServerSetup";
import { PanelLinks, SettingsFrame } from "./SettingsFrame";
import { SettingsPanel } from "./SettingsPanel";
import { useTabInAddress } from "./useTabInAddress";

/** Everyone signed in reads how the server is set up. The admin also has what changes it. */
export function SettingsDashboard() {
  if (useAuth().user?.is_admin) return <AdminSettings />;
  return (
    <>
      <PageHeader title="Settings" description="You can read every setting here, but not change them, because they apply to everyone." />
      <ForYourOwn />
      <SettingsFrame menu={<PanelLinks parts={GROUPS} />}>
        <ChatModelState className="mb-6" />
        <ServerSetup />
      </SettingsFrame>
    </>
  );
}

/** Where the settings that are anyone's to change are: they are not on this page, and nothing else here would say so. */
function ForYourOwn() {
  const pipelines = useHasPipelines();
  return (
    <Note title="To try other settings on your own files" className="mb-8 max-w-[44rem]">
      <p><Helped text="For another passage size, open a file in" words={["chunk"]} /> <Link href="/files" className="link">Files</Link> and press “Cut it another way”.</p>
      {pipelines && <p>For the search and the answer, make a pipeline of your own in <Link href="/build" className="link">Build</Link>.</p>}
    </Note>
  );
}

const TABS = [
  { id: "models", label: "Chat model" },
  { id: "retrieval", label: "Search" },
  { id: "status", label: "Server" },
  { id: "setup", label: "How it is set up" },
];

function AdminSettings() {
  const [active, open] = useTabInAddress(TABS);
  const { reload } = useSetup();
  // The button that was pressed goes away with its tab, so the focus goes to the tab that opens.
  const goTo = (tab: string) => {
    open(tab);
    document.getElementById(`tab-${tab}`)?.focus();
  };
  const now = active ?? "";
  return (
    <>
      <PageHeader title="Settings" description="Only you, as the admin, can change these. They apply to everyone." />
      <SettingsFrame menu={<Tabs tabs={TABS} active={now} onChange={open} label="Settings" upright />}>
        {/* Every tab begins with how the chat model stands. The first says it from what it asked itself. */}
        <TabPanel id="models" active={now}><ModelsTab onChanged={reload} /></TabPanel>
        <TabPanel id="retrieval" active={now}><ChatModelState className="mb-6" /><RetrievalTab onChanged={reload} /></TabPanel>
        <TabPanel id="status" active={now}><ChatModelState className="mb-6" /><SettingsPanel /></TabPanel>
        <TabPanel id="setup" active={now}>
          <ChatModelState className="mb-6" />
          <p className="mb-6 text-fg-muted">Everyone who is signed in can read this.</p>
          <ServerSetup onChange={goTo} />
        </TabPanel>
      </SettingsFrame>
    </>
  );
}
