"use client";

import { AccountMenu } from "./AccountMenu";
import { AskFromHere } from "./AskFromHere";
import { TopBar } from "./TopBar";

/** The top of every page for someone who is signed in. */
export function Header() {
  return <TopBar><AskFromHere /><AccountMenu /></TopBar>;
}
