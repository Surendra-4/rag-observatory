"use client";

import * as React from "react";
import Link from "next/link";
import { buttonClass } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { PageHeader } from "@/components/ui/Page";
import { Waiting } from "@/components/ui/Section";
import { useAuth } from "@/lib/auth/AuthContext";
import { useSetup, type UseSetup } from "@/lib/hooks/useSetup";
import { DEFAULTS } from "@/lib/learn/defaults";
import { ANSWER_STEPS, FILE_STEPS, TWO_HALVES } from "@/lib/learn/steps";
import { Contents } from "./Contents";
import { Experiments } from "./Experiments";
import { Glossary } from "./Glossary";
import { Kinds } from "./Kinds";
import { signUpFor } from "./Part";
import { Steps } from "./Steps";
import { useArrival } from "./useArrival";
import { useVisitor } from "./useVisitor";

/** What someone without an account reads in place of their own server's numbers. */
const A_NEW_SERVER: UseSetup = { setup: DEFAULTS, loading: false, error: null, reload: () => {} };

/** The contents beside the page. They are there from the start: in a narrow window their bar would push down the title when it came. */
const BESIDE = "xl:grid xl:grid-cols-[15rem_minmax(0,1fr)] xl:gap-x-14";

/**
 * The room "How it works": both halves of the pipeline, the kinds of index, the experiments and the glossary, on one page
 * to read, for everyone. It waits until it is known who reads it, since that decides whose numbers it gives. `plate` is its
 * engraving, which the server draws.
 */
export function LearnPage({ plate }: { plate?: React.ReactNode }) {
  const { ready, status } = useAuth();
  return (
    <>
      <PageHeader title="How it works" description="What happens to a file you add and to a question you ask, step by step." plate={plate} />
      {ready && status !== "loading" ? <AllOfIt /> : <div className={BESIDE}><Contents numbered /><Waiting label="Loading the page" /></div>}
    </>
  );
}

function AllOfIt() {
  const own = useSetup();
  const server = useVisitor() ? A_NEW_SERVER : own;
  const arrival = useArrival(server.loading);
  return (
    <div className={BESIDE}>
      <Contents numbered />
      <div className="min-w-0">
        <ErrorBox error={server.error} title="The settings of this server did not load" onRetry={server.reload} className="mb-10" />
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
