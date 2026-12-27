import { WaitingWords } from "@/components/ui/WaitingWords";
import type { SignInAsBuilt } from "@/lib/serverAsBuilt";
import { SheetTitle } from "./AuthShell";

/**
 * A sheet before its scripts are there: its title and the outline of its form, as high as what comes, so that nothing moves
 * when it does. On a slow line that is all there is for some seconds.
 */
export function SheetOpening({ title, line, fields, asBuilt }: { title: string; line: string; fields: number; asBuilt?: SignInAsBuilt | null }) {
  const ways = [asBuilt?.google, asBuilt?.github].filter(Boolean).length;
  return (
    <div role="status">
      <SheetTitle>{title}</SheetTitle>
      <p className="mt-2 text-fg-muted">{line}</p>
      <div aria-hidden="true" className="mt-6 space-y-5">
        {ways > 0 && <div className="grid gap-3">{Array.from({ length: ways }, (_, i) => <div key={i} className="h-11 rounded border border-border" />)}<div className="mt-2 h-5" /></div>}
        <div className="space-y-4">
          {Array.from({ length: fields }, (_, i) => <div key={i}><div className="waiting h-4 w-24" /><div className="mt-3 h-[2.875rem] rounded border border-border bg-surface" /></div>)}
          <div className="waiting !mt-6 h-11" />
        </div>
      </div>
      <div className="mt-5"><WaitingWords label="Opening the form" /></div>
    </div>
  );
}
