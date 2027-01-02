"use client";

import * as React from "react";
import { Contents } from "@/components/learn/Contents";
import { SampleFile } from "@/components/ingest/SampleFile";
import { GuideStrip } from "@/components/learn/GuideStrip";
import { Note } from "@/components/ui/Note";
import { PageHeader } from "@/components/ui/Page";
import { useMedia } from "@/components/ui/useMedia";
import { plural } from "@/lib/utils/format";
import { Benchmark } from "./lab/Benchmark";
import { Build } from "./lab/Build";
import { Builds } from "./lab/Builds";
import { MainAction } from "./lab/MainAction";
import { LabRoomProvider, useLabRoom } from "./lab/room";
import { OnThePage, type SectionId } from "./lab/RoomSection";
import { ServerIndexes } from "./lab/ServerIndexes";
import { StressTest } from "./lab/StressTest";
import { TryQuestion } from "./lab/TryQuestion";
import { Vectors } from "./lab/Vectors";
import { YourIndexes } from "./lab/YourIndexes";
import { YourOwnSection } from "./lab/YourOwn";
import { Helped } from "@/components/learn/words";

/** The sections of the room, in the order of the work. The last one is there only on a server with indexes of its own. */
const PARTS: ReadonlyArray<{ id: SectionId; title: string }> = [
  { id: "build", title: "Build an index" },
  { id: "your-indexes", title: "Your indexes" },
  { id: "benchmark", title: "Compare them" },
  { id: "stress-test", title: "Under load" },
  { id: "try", title: "Try a question" },
  { id: "your-own", title: "Your own" },
  { id: "server-indexes", title: "Server indexes" },
];

/**
 * Everyone signed in can build indexes over their own passages here, in the browser. The server's own tools are the
 * admin's. One page of sections, in the order of the work: build, look at what was built, measure it, ask it, make one's own.
 */
export function IndexesRoom({ plate }: { /** The engraving beside its title. */ plate?: React.ReactNode }) {
  const phone = useMedia("(max-width: 39.9375rem)");
  const [here, setHere] = React.useState<readonly SectionId[]>([]);
  const tell = React.useCallback((id: SectionId, is: boolean) => setHere((all) => (is ? [...all, id] : all.filter((one) => one !== id))), []);
  const parts = React.useMemo(() => PARTS.filter(({ id }) => here.includes(id)), [here]);
  return (
    <LabRoomProvider>
      <Builds>
        <PageHeader
          title="Indexes" description={<Helped text="Build your own indexes over your passages, measure them, and see what each one saves and what it misses." words={["vector-index", "chunk"]} />} plate={plate}
          actions={<MainAction />}
        />
        <LittleToSearch />
        {/* The list is narrower than on the reading pages, and leaves the table of indexes the width it needs for its columns. */}
        <div className="xl:grid xl:grid-cols-[12rem_minmax(0,1fr)] xl:gap-x-12">
          <Contents parts={parts} numbered />
          <OnThePage.Provider value={tell}>
            <div className="min-w-0 space-y-14">
              {/* On a phone the first thing to do comes first, and the next experiment after it. */}
              <div>
                <Build picture={<Vectors />} experiment={<GuideStrip className="mt-9 max-sm:hidden" />} />
                {phone && <GuideStrip className="mt-8" />}
              </div>
              <YourIndexes />
              <Benchmark />
              <StressTestHere />
              <TryQuestion />
              <YourOwnSection />
              <ServerIndexes />
            </div>
          </OnThePage.Provider>
        </div>
      </Builds>
    </LabRoomProvider>
  );
}

/** Under this many passages there are only a handful of groups to sort into, and the numbers say little of any index. */
const FEW = 50;

/** With nothing or next to nothing of one's own there is little to see here: what it takes, and two ways to have more to search. */
function LittleToSearch() {
  const { status, data } = useLabRoom();
  if (status === "empty") return <SampleFile className="-mt-4 mb-10" />;
  const count = data?.vectors.count;
  if (status !== "ready" || !count || count >= FEW) return null;
  return (
    <Note title={`You have ${plural(count, "passage")}: too few to tell indexes apart`} className="mb-10 max-w-[44rem]">
      <p>An index pays off when there is much to search. Add a longer file, or <a href="#stress-test" className="link">try 20,000 made-up vectors</a>.</p>
      <SampleFile className="mt-3" />
    </Note>
  );
}

/** The room's own lab knows before the first test does whether this browser can build in the background. */
function StressTestHere() {
  const { lab } = useLabRoom();
  return <StressTest holdsUp={lab?.onPageThread} />;
}
