import { safeNext } from "@/lib/utils/paths";

/** Why a page that someone was on their way to needs an account, in a line over the form that makes one. */
const WHY: Readonly<Record<string, string>> = {
  ask: "Ask searches your own files, so you need an account.",
  files: "Adding your own files needs an account.",
  build: "Build works on your own files, so you need an account.",
  evaluate: "Evaluate tests search on your own files, so you need an account.",
  indexes: "Indexes are built from your own files, so you need an account.",
  settings: "You need an account to see Settings.",
  account: "You need an account for this page.",
  dashboard: "You need an account for this page.",
};

/** Nothing where nobody was on their way anywhere, or to a page open to everyone. */
export function whyAccount(next: string | null): string | null {
  const [, room] = /^\/([a-z]+)(?:[/?#]|$)/.exec(safeNext(next)) ?? [];
  return (room && WHY[room]) || null;
}
