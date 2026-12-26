"use client";

import Link from "next/link";
import * as React from "react";
import { Button, buttonClass } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field, Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { PageHeader } from "@/components/ui/Page";
import { Section, Waiting } from "@/components/ui/Section";
import { DEFAULTS } from "@/content/pipelines";
import { pipelinesApi } from "@/lib/api";
import type { Pipeline } from "@/lib/api/pipelines";
import { useAuth } from "@/lib/auth/AuthContext";
import { pipelineIn, typedIn, withoutTyped } from "@/lib/pipelines/link";
import { changesInWords } from "@/lib/pipelines/say";
import { asError } from "@/lib/utils/asError";
import { TypedWords } from "./TypedWords";

/** The most characters of a name: `Name` in src/api/pipeline_schemas.py. */
const NAME_CHARS = 100;

/**
 * What someone was looking at when they went to sign in. A sign-in with a password stays on this page, and brings them back to an
 * address without it. In memory alone: nothing of a link is kept in the browser or put into another address.
 */
let lookedAt = "";

function onHashChange(changed: () => void) {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
}
const useHash = (): string | null => React.useSyncExternalStore(onHashChange, () => window.location.hash || lookedAt, () => null);

/** Shows the pipeline that a link holds, to anyone. Nothing is sent before someone with an account takes it. */
export function SharedPipeline() {
  const hash = useHash();
  const pipeline = React.useMemo(() => (hash ? pipelineIn(hash) : null), [hash]);
  if (hash === null) return <Waiting label="Opening the link" />;
  if (!hash || hash === "#") {
    return <PageHeader title="There is no pipeline in this address" description="A shared pipeline stands behind the # of its link. Open the whole link again, as it was sent to you." />;
  }
  if (!pipeline) {
    return <PageHeader title="This link is damaged" description="A part of it is missing, or it was changed on its way. Ask for it again, and copy the whole address." />;
  }
  return <Shown key={hash} hash={hash} pipeline={pipeline} />;
}

function Shown({ hash, pipeline }: { hash: string; pipeline: Pipeline }) {
  const changes = changesInWords(DEFAULTS, withoutTyped(pipeline));
  const typed = typedIn(pipeline);
  return (
    <>
      <PageHeader
        title="A shared pipeline"
        description="Somebody chose how files are cut and searched, and what an answer is made from. It holds none of their files, and the site does not know who made it."
      />
      <Section title="What it does its own way" className="mt-2">
        {changes.length
          ? <ul className="max-w-[44rem] divide-y divide-border border-y border-border">{changes.map((change) => <li key={change} className="py-3 [overflow-wrap:anywhere]"><bdi>{change}</bdi></li>)}</ul>
          : <p className="max-w-[54ch]">{typed.length ? "But for the words below, it" : "It"} does everything as the site does it.</p>}
        {changes.length > 0 && <p className="mt-4 max-w-[54ch] text-fg-muted">Everything else is as the site does it.</p>}
      </Section>
      {typed.length > 0 && (
        <Section title="Written by whoever made this link" description="These are their words and not the site’s. Read them before you take the pipeline: what stands under “Added instructions” goes to the chat model with each of your questions and with passages of your files.">
          <TypedWords typed={typed} />
        </Section>
      )}
      <Take hash={hash} pipeline={pipeline} />
    </>
  );
}

function Take({ hash, pipeline }: { hash: string; pipeline: Pipeline }) {
  const { status, user } = useAuth();
  if (status === "authenticated" && user) return <TakeIt pipeline={pipeline} />;
  if (status === "loading") return null;
  const remember = () => { lookedAt = hash; };
  return (
    <Section title="Use it on your own files" description="It takes an account. The site is not told what is in this link, so if you come back to an empty page, open the link again.">
      <div className="flex flex-wrap gap-3">
        <Link href="/signup?next=%2Fp" onClick={remember} className={buttonClass()}>Create an account</Link>
        <Link href="/login?next=%2Fp" onClick={remember} className={buttonClass({ variant: "secondary" })}>Sign in</Link>
      </div>
    </Section>
  );
}

function TakeIt({ pipeline }: { pipeline: Pipeline }) {
  const id = React.useId();
  const [name, setName] = React.useState("Shared pipeline");
  const [state, setState] = React.useState<"here" | "going" | "taken">("here");
  const [error, setError] = React.useState<Error | null>(null);
  const next = React.useRef<HTMLAnchorElement>(null);
  React.useEffect(() => { if (state === "taken") next.current?.focus(); }, [state]);

  const take = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state !== "here" || !name.trim()) return;
    setState("going");
    setError(null);
    try {
      await pipelinesApi.savePipeline({ name: name.trim(), pipeline });
      lookedAt = "";
      setState("taken");
    } catch (problem) {
      setError(asError(problem));
      setState("here");
    }
  };

  if (state === "taken") {
    return (
      <Section title="Use it on your own files">
        <Note tone="success" title={`“${name.trim()}” is with your pipelines now`} action={<Link ref={next} href="/build" className={buttonClass()}>Open Build</Link>}>
          In Build you can change it, make its passages and use it in Ask.
        </Note>
      </Section>
    );
  }
  return (
    <Section title="Use it on your own files" description="A copy goes to your pipelines in Build. Nothing is searched or changed before you use it.">
      <form onSubmit={(e) => void take(e)} className="flex max-w-[44rem] flex-wrap items-end gap-3">
        <Field label="Name it" htmlFor={id} className="min-w-0 flex-1 basis-64">
          <Input id={id} dir="auto" value={name} maxLength={NAME_CHARS} autoComplete="off" required onChange={(e) => setName(e.target.value)} />
        </Field>
        <Button type="submit" loading={state === "going"}>Take this pipeline</Button>
      </form>
      <ErrorBox error={error} title="It was not taken" className="mt-5 max-w-[44rem]" />
    </Section>
  );
}
