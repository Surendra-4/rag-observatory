"use client";

import * as React from "react";
import Link from "next/link";
import { SampleFile } from "@/components/ingest/SampleFile";
import { ExportButtons } from "@/components/pipelines/Export";
import { buttonClass } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field, Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { PageHeader } from "@/components/ui/Page";
import { Section, Waiting } from "@/components/ui/Section";
import { useAsk } from "@/lib/ask/AskContext";
import { room } from "@/lib/pipelines/room";
import { FootBar } from "./FootBar";
import { Stages } from "./Stages";
import { InUse, Presets, YourPipelines } from "./Start";
import { useFocusStays } from "./useFocusStays";
import { useRoom, useWork } from "./useRoom";

/** The most characters of a name: `Name` in src/api/pipeline_schemas.py. */
const NAME_CHARS = 100;

/**
 * Where a person chooses every stage of a pipeline of their own, reads what each choice does, tries it on their files and
 * then asks through it. The state is that of lib/pipelines/room.ts, which outlasts a look at another room.
 */
export function BuildRoom() {
  const { answer, opened, error, loading, said } = useRoom();
  React.useEffect(() => { void room.load(); }, []);
  useAsksBeforeLeaving();
  const { library } = useAsk();
  const stays = useFocusStays();
  return (
    <div ref={stays}>
      <PageHeader
        title="Build"
        description="Choose how your files are cut and searched, try each choice on them, and then ask through it."
        actions={opened && <ExportButtons id={opened.id} pipeline={opened.draft} saved={opened.id !== null && !room.unsaved()} names={Object.fromEntries((library ?? []).map((file) => [file.doc_id, file.document_name ?? ""]))} />}
      />
      <p role="status" className="sr-only">{said}</p>
      {error && <ErrorBox title={answer ? "Your pipelines could not be updated" : "Your pipelines did not load"} error={error} onRetry={() => void room.load()} className="mb-8 max-w-[44rem]" />}
      {answer && opened ? <Room /> : loading && <Waiting label="Loading your pipelines" />}
    </div>
  );
}

function Room() {
  return (
    <>
      <FirstVisit />
      <InUse />
      <YourPipelines />
      <Presets />
      <Section title="Stage by stage" description="Twelve stages, in the order of the work. The first five make the passages of your files, and the others find and use them." actions={<Name />}>
        <Stages />
      </Section>
      <FootBar />
    </>
  );
}

/** Until somebody has saved a pipeline: the one thing to do first, and what is theirs at the end of it. */
function FirstVisit() {
  const { answer } = useRoom();
  const { library } = useAsk();
  if (!answer || answer.pipelines.length || !library) return null;
  if (!library.length) return (
    <Note title="Start by adding a file" className="mb-8 max-w-[44rem]">
      <p>Every stage is tried on your own files. With one in, you can set up the search your way and have Ask use it.</p>
      <p className="mt-3"><Link href="/files" className={buttonClass()}>Add a file</Link></p>
      <SampleFile className="mt-3" />
    </Note>
  );
  return (
    <Note title="Start with one of the four below" className="mb-8 max-w-[44rem]">
      <p>Press “Start from it”, change a stage and try a question. Save it and use it in Ask, and Ask answers your way.</p>
    </Note>
  );
}

function Name() {
  const { opened } = useWork();
  const id = React.useId();
  return (
    <Field label="Name of this pipeline" htmlFor={id} className="w-full sm:w-72">
      <Input id={id} dir="auto" value={opened.name} maxLength={NAME_CHARS} autoComplete="off" onChange={(e) => room.rename(e.target.value)} />
    </Field>
  );
}

/** Closing the tab loses what is not saved, since nothing of it is kept in the browser. Another room of the site does not. */
function useAsksBeforeLeaving() {
  useRoom();
  const touched = room.touched();
  React.useEffect(() => {
    if (!touched) return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ""; // older browsers ask only when this is set
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [touched]);
}
