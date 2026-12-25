"use client";

import { AccountMenu } from "./AccountMenu";
import { AskFromHere } from "./AskFromHere";
import { TopBar } from "./TopBar";

// The name leads home, as it does for a visitor. Ask is the first of the rooms beside it.
const HOME = { href: "/", label: "The RAG Observatory home" };

/** What every page has at its top for someone who is signed in. `question`: a question can be asked from here, as the page has no box for one. */
export function HeaderBar({ question }: { question?: boolean }) {
  return (
    <TopBar home={HOME}>
      {question && <AskFromHere />}
      <AccountMenu />
    </TopBar>
  );
}
