"use client";

import { APP_HOME } from "@/lib/utils/paths";
import { AccountMenu } from "./AccountMenu";
import { AskFromHere } from "./AskFromHere";
import { TopBar } from "./TopBar";

const HOME = { href: APP_HOME, label: "The RAG Observatory, ask a question" };

/** What every page has at its top for someone who is signed in. `question`: a question can be asked from here, as the page has no box for one. */
export function HeaderBar({ question }: { question?: boolean }) {
  return (
    <TopBar home={HOME}>
      {question && <AskFromHere />}
      <AccountMenu />
    </TopBar>
  );
}
