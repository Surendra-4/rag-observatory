import { safeNext } from "@/lib/utils/paths";

/** Why a page that someone was on their way to needs an account, in a line over the form that makes one. */
const WHY: Readonly<Record<string, string>> = {
  ask: "Ask works on your own files, so it needs an account.",
  files: "The Files page holds your own files, so it needs an account.",
  build: "Build works on your own files, so it needs an account.",
  evaluate: "Evaluate measures searches over your own files, so it needs an account.",
  indexes: "Indexes are built from your own files, so they need an account.",
  settings: "Settings belong to an account.",
  account: "This page is part of an account.",
  dashboard: "This page is part of an account.",
};

/** Nothing where nobody was on their way anywhere, or to a page open to everyone. */
export function whyAccount(next: string | null): string | null {
  const [, room] = /^\/([a-z]+)(?:[/?#]|$)/.exec(safeNext(next)) ?? [];
  return (room && WHY[room]) || null;
}
