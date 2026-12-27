"use client";

import * as React from "react";
import { LoadingMap } from "@/components/lab/map/Blank";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { cn } from "@/lib/utils/cn";
import { BOARD, BUILD_SIDE, COLUMNS, MAP_SIDE } from "./shape";

type Ready = { Bench: typeof import("./Bench").Bench; example: import("./example").Example };

type State =
  /** Nobody has come near it yet. */
  | { at: "waiting" }
  /** `done`: the share of the vectors that has arrived; null while the lab itself is on its way. */
  | { at: "loading"; done: number | null }
  | ({ at: "ready" } & Ready)
  | { at: "failed"; error: Error };

/** The lab is fetched once it is this close to the screen, in screens. */
const NEAR = "50% 0px";

/** Why the lab's code is not here, in words for a visitor. What happened is the `cause`. */
export function codeFailed(cause: Error): Error {
  // The bundler's name for a script that did not load. A browser does not say whether the line was down or the server no
  // longer has it, which is so after an update. Any other error comes from a script that did load.
  return new Error(cause.name === "ChunkLoadError"
    ? "The lab did not arrive. Check your connection and try again. If that does not help, load the page again."
    : "Something in the lab itself broke. Load the page again.", { cause });
}

/** Asks for the code and the vectors at the same time. */
async function open(vectors: string, signal: AbortSignal, onProgress: (done: number) => void): Promise<Ready> {
  const sent = fetch(vectors, { signal });
  sent.catch(() => {}); // `openExample` says so, unless the code does not come either
  const { Bench, openExample } = await import("./Bench").catch((cause: Error) => { throw codeFailed(cause); });
  return { Bench, example: await openExample(sent, signal, onProgress) };
}

/** Holds the lab’s place on the page, and brings the lab when someone comes near or touches it. */
export function Stage({ vectors, children }: {
  /** The address of those of the example. */
  vectors: string;
  /** Its title and what is said about it, there from the start and left as it is when the lab comes. */
  children?: React.ReactNode;
}) {
  const place = React.useRef<HTMLDivElement>(null);
  /** How often it was asked for. */
  const [asked, setAsked] = React.useState(0);
  const [state, setState] = React.useState<State>({ at: "waiting" });
  const want = () => setAsked((before) => before || 1);

  React.useEffect(() => {
    if (asked || !place.current) return;
    const near = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setAsked(1); }, { rootMargin: NEAR });
    near.observe(place.current);
    return () => near.disconnect();
  }, [asked]);

  React.useEffect(() => {
    if (!asked) return;
    const stop = new AbortController();
    const show = (next: State) => { if (!stop.signal.aborted) setState(next); };
    show({ at: "loading", done: null });
    open(vectors, stop.signal, (done) => show({ at: "loading", done })).then(
      (ready) => show({ at: "ready", ...ready }),
      (error: Error) => {
        if (stop.signal.aborted) return;
        console.error("The lab on the home page did not open.", error);
        show({ at: "failed", error });
        stop.abort(); // what is still under way, and the lab if there is one, are of no use now
      },
    );
    return () => stop.abort();
  }, [asked, vectors]);

  const again = () => {
    place.current?.focus({ preventScroll: true }); // the button goes, and what comes next is here
    setAsked(asked + 1);
  };

  return (
    <div ref={place} tabIndex={-1} onPointerDown={want} onFocus={want} className={cn(COLUMNS, "focus:outline-none")}>
      <div>{children}</div>
      {state.at === "ready"
        ? <state.Bench example={state.example} />
        : <Placeholder words={wordsFor(state)}>
          {state.at === "loading" && <ProgressBar value={state.done === null || state.done === 1 ? null : state.done * 100} name="Loading the lab" className="mt-20 w-60 max-w-full" />}
          {state.at === "failed" && <ErrorBox title="The lab did not open" error={state.error} onRetry={again} className="w-full max-w-[29rem]" />}
        </Placeholder>}
    </div>
  );
}

function wordsFor(state: Exclude<State, { at: "ready" }>): string {
  if (state.at === "loading") return state.done === 1 ? "Placing the passages on the map" : "Loading the passages of the example";
  return state.at === "waiting" ? "The passages of the example, as dots on a map" : "";
}

/** The outlines of the lab as it opens, and no higher than it: a question and the map, and beside them one index to build. */
function Placeholder({ words, children }: { words: string; children: React.ReactNode }) {
  return (
    <>
      <div className={cn(MAP_SIDE, "[container-type:inline-size]")}>
        <div aria-hidden="true">
          <Bar className="mt-1 h-5 max-w-96" />
          {/* On a phone the question takes two lines, and the way to read the map has one of its own. */}
          <Bar className="mt-2 h-5 w-24 sm:hidden" />
          <div className="mb-3 mt-2 flex h-16 items-start gap-x-5 pt-3 sm:h-11">{times(5, (i) => <Bar key={i} className="h-4 w-10 sm:w-14" />)}</div>
        </div>
        <div className="relative">
          <LoadingMap words={words} className="aspect-[4/5] [&_p]:text-balance max-h-[min(44rem,78vh)] min-h-[20rem] [@container(min-width:34rem)]:aspect-[16/10]" />
          <div className="absolute inset-0 grid place-items-center p-5">{children}</div>
        </div>
        {/* What the map says of itself, the files and the signs on it, and the line that lists what was found. */}
        <div aria-hidden="true" className="mt-5">
          <Bar className="h-4 max-w-96" />
          <Bar className="mt-2 h-4 w-1/2" />
          <div className="mt-6 flex flex-wrap gap-x-6 gap-y-7 sm:gap-y-6">{times(4, (i) => <Bar key={i} className="h-4 w-52 max-w-full" />)}</div>
          <Bar className="mt-6 h-4 max-w-64" />
          <Bar className="mt-8 h-4 w-48" />
        </div>
      </div>
      <div aria-hidden="true" className={cn(BUILD_SIDE, BOARD)}>
        <div className="py-5">
          <Bar className="mt-1 h-5 w-32" />
          <Bar className="mt-3 h-4" />
          <Bar className="mt-2 h-4 w-2/3" />
          <Bar className="mt-5 h-11 w-36" />
          <Bar className="mt-4 h-3 w-4/5" />
        </div>
        <div className="py-3"><Bar className="h-5 w-24" /></div>
      </div>
    </>
  );
}

const times = (count: number, draw: (i: number) => React.ReactNode) => Array.from({ length: count }, (_, i) => draw(i));

/** A place for words. */
const Bar = ({ className }: { className: string }) => <div className={cn("rounded bg-sunken", className)} />;
