"use client";

import * as React from "react";
import Link from "next/link";
import { buttonClass } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { PageHeader } from "@/components/ui/Page";
import { useSetup } from "@/lib/hooks/useSetup";
import { DEFAULTS } from "@/lib/learn/defaults";
import { ANSWER_STEPS, FILE_STEPS, TWO_HALVES } from "@/lib/learn/steps";
import { cn } from "@/lib/utils/cn";
import { Contents } from "./Contents";
import { Experiments } from "./Experiments";
import { Glossary } from "./Glossary";
import { Kinds } from "./Kinds";
import styles from "./learn.module.css";
import { signUpFor } from "./Part";
import type { Server } from "./ServerFacts";
import { Steps } from "./Steps";
import { useArrival } from "./useArrival";
import { useVisitor } from "./useVisitor";

/** What everyone reads until their own server has said its numbers, and someone without an account always. */
const A_NEW_SERVER: Server = { setup: DEFAULTS, byDefault: true };

/** The contents beside the page. */
const BESIDE = "xl:grid xl:grid-cols-[15rem_minmax(0,1fr)] xl:gap-x-14";

/**
 * The room "How it works": both halves of the pipeline, the kinds of index, the experiments and the glossary, on one page
 * to read, for everyone. All of its text is in the page that the server sends. Only whose numbers it gives and where its
 * links lead wait until it is known who reads it. `plate` is its engraving, which the server draws.
 */
export function LearnPage({ plate }: { plate?: React.ReactNode }) {
  return (
    <>
      <PageHeader title="How it works" description="What happens to a file you add and to a question you ask, step by step." plate={plate} />
      <Guide />
    </>
  );
}

function Guide() {
  const { setup, loading, error, reload } = useSetup();
  const server = React.useMemo((): Server => (setup ? { setup } : A_NEW_SERVER), [setup]);
  const { arrival, arrived } = useArrival(loading);
  return (
    <div className={cn(BESIDE, !arrived && styles.served)}>
      <Contents numbered />
      <div className="min-w-0">
        <ErrorBox error={error} title="The settings of this server did not load" onRetry={reload} className="mb-10" />
        {/* Each chapter is drawn again for another place or another server only. Who reads is known a moment after the page has come
            to life, and only its links and its boxes to tick ask for that. */}
        <div className="space-y-20">
          <Steps section="file" line={TWO_HALVES.file} steps={FILE_STEPS} server={server} arrival={arrival} />
          <Steps section="question" line={TWO_HALVES.question} steps={ANSWER_STEPS} server={server} arrival={arrival} />
          <Kinds setup={server.setup} arrival={arrival} />
          <Experiments arrival={arrival} />
          <Glossary arrival={arrival} />
          <WhereNext />
        </div>
      </div>
    </div>
  );
}

/** At the end of the page: the two rooms where all of this is done. */
function WhereNext() {
  const [ask, build] = useVisitor()
    ? [{ href: "/#example", text: "See it in an example" }, signUpFor("/indexes", "Sign up to build an index")]
    : [{ href: "/ask", text: "Ask a question" }, { href: "/indexes", text: "Build an index" }];
  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-5 border-t border-accent pt-7">
      <p className="me-auto font-display text-[1.75rem] leading-tight tracking-[-0.01em]">Now see it at work.</p>
      <Link href={ask.href} className={buttonClass()}>{ask.text}</Link>
      <Link href={build.href} className="link inline-flex min-h-11 items-center">{build.text}</Link>
    </div>
  );
}
