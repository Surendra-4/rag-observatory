import { REPO } from "@/components/layout/SiteFooter";
import { SECTION } from "@/components/learn/SectionTitle";
import { ChevronIcon } from "@/components/ui/icons";
import { Facts } from "@/components/ui/Section";
import { dayInWords } from "@/lib/findings/posts";
import type { Made } from "@/lib/findings/types";
import { print, withCommas } from "@/lib/findings/units";
import { together } from "@/lib/utils/format";
import { cn } from "@/lib/utils/cn";
import { SMALL_TITLE } from "./sizes";

export const METHOD = { id: "method", title: "How it was measured" };

const Code = ({ children }: { children: string }) => <code className="font-mono text-sm [overflow-wrap:anywhere]">{children}</code>;
const Name = ({ children }: { children: string }) => <h3 className="mt-8 font-display text-[1.1875rem] font-normal italic">{children}</h3>;

/** An author names a setting as the code does ("chunk_size") or in words ("nearest asked for"). */
const labelOf = (name: string) => (/[_.]/.test(name) ? <Code key={name}>{name}</Code> : name.charAt(0).toUpperCase() + name.slice(1));

/** A seed is a name and no amount, so it has no commas. */
const settingOf = (name: string, value: number | string | boolean): string => {
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "string") return withCommas(value);
  return /\bseed\b/i.test(name) ? String(value) : value.toLocaleString("en-US", { maximumFractionDigits: 20 });
};

/** A run from before its code was committed says so in words. There is nothing to look at then, and the day it ran stands alone. */
const isCommit = (commit: string): boolean => /^[0-9a-f]{7,40}$/i.test(commit);

/** What it takes to make the numbers again. It is closed until someone asks. */
export function Method({ made: { script, on, commit, seconds, data, models, settings, machine } }: { made: Made }) {
  return (
    <section id={METHOD.id} tabIndex={-1} aria-label={METHOD.title} className={cn(SECTION, "mt-16 max-w-[var(--measure)] border-y border-border py-6")}>
      <details className="group">
        <summary className="!flex w-full hover:[&_h2]:text-accent-text">
          <span className="min-w-0">
            {/* The chevron stands beside the heading, not at the far end of the block. */}
            <span className="flex items-center gap-2"><h2 className={SMALL_TITLE}>{METHOD.title}</h2><ChevronIcon className="shrink-0 text-xl text-accent-text transition-transform group-open:rotate-180" /></span>
            <span className="mt-1 block text-[0.9375rem] text-fg-muted group-open:hidden">The script, the data and its licence, the settings, and the time it took.</span>
          </span>
        </summary>
        <p className="reading mt-3">A script wrote every number on this page. The script and the data are public, so you can run it yourself. The times depend on the machine.</p>
        <Facts
          className="mt-4"
          rows={[
            ["Script", <a key="script" href={`${REPO}/blob/main/${script}`} className="link"><Code>{script}</Code></a>],
            ["Run on", dayInWords(on)],
            ...(isCommit(commit) ? [["Code it ran", <a key="commit" href={`${REPO}/commit/${commit}`} className="link"><Code>{commit.slice(0, 7)}</Code></a>] as const] : []),
            ["Time it took", print(seconds, "s")],
            ["Machine", together(machine)],
          ]}
        />
        <Name>The data</Name>
        <ul className="divide-y divide-border">
          {data.map(({ name, what, license, source, version }) => (
            <li key={name} className="py-3 [overflow-wrap:anywhere]">
              <p><a href={source} className="link">{name}</a>{version && <span className="text-fg-muted">, version {version}</span>}</p>
              <p className="mt-1">{withCommas(what)}</p>
              <p className="mt-1 text-[0.9375rem] text-fg-muted">Licence: {license}</p>
            </li>
          ))}
        </ul>
        <Name>The models</Name>
        <Facts rows={Object.entries(models).map(([role, model]) => [labelOf(role), <Code key={role}>{model}</Code>])} />
        <Name>Held fixed</Name>
        <Facts rows={Object.entries(settings).map(([name, value]) => [labelOf(name), settingOf(name, value)])} />
      </details>
    </section>
  );
}
