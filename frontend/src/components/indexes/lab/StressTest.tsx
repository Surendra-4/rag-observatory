"use client";

import * as React from "react";
import { IndexTag } from "@/components/charts/IndexTag";
import { indexName } from "@/components/charts/indexKinds";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { CheckIcon } from "@/components/ui/icons";
import { Note } from "@/components/ui/Note";
import { Field } from "@/components/ui/Input";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { TermPill } from "@/components/ui/Term";
import { useSay, useToast } from "@/components/ui/Toast";
import { applying, checkParams, FAMILIES, recipeFor } from "@/lib/lab/recipes";
import type { IndexKind, ParamSpec } from "@/lib/lab/types";
import { FAMILY_WORDS } from "@/lib/learn/indexes";
import { OWN_WORDS } from "@/lib/learn/parts";
import { termOf } from "@/lib/learn/terms";
import { count } from "@/lib/usage";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";
import { calledFor, chosenWith, partsIn, planOf, suggestedFor } from "./plan";
import { RoomSection } from "./RoomSection";
import { SettingsButton, SettingSlider } from "./SettingSlider";
import {
  buildTime, CHOICES, COUNTS, DIMS, isPhone, memoryFor, roughMemory, roughTime, speedOfDevice, startingSettings, testTime, TICKED, tooLarge, type Choice, type Size,
} from "./stress";
import { Growth, Results, Steps } from "./StressReport";
import { useStressRuns, type Ending, type StressRun } from "./stressRuns";

/** A test goes on in a tab that is out of sight, but not in one that was forgotten: it holds a lot of memory. */
const OUT_OF_SIGHT_MS = 15 * 60_000;

type Changed = Partial<Record<IndexKind, Readonly<Record<string, number>>>>;

/**
 * What indexes are for: the same kinds over many more vectors than one person’s files give, made up on this device.
 * `holdsUp`: whether another lab of this page found that this browser has no worker for it. A test finds out by itself only once it runs.
 */
export function StressTest({ holdsUp = false }: { holdsUp?: boolean }) {
  const { runs, onPageThread, start, stop } = useStressRuns();
  const [newest] = runs;
  const running = newest !== undefined && newest.ending === null;
  useEndWithPage(running, stop);
  const toast = useToast();
  const say = useSay();
  const begin = async (size: Size, choices: Choice[]) => {
    say("The stress test has started."); // what it does is drawn, and a screen reader is told of the start and of the end
    if ((await start(size, choices)) !== "finished") return;
    toast("The stress test is finished");
    count("stress_run", { n: size.count });
  };
  return (
    <RoomSection
      id="stress-test"
      title="Under load"
      term={<TermPill {...termOf("synthetic")} />}
      description="See what an index saves once there is much to search. The vectors are made up on this device, so the results say nothing about your files."
    >
      <Setup running={running ? newest : null} holdsUp={holdsUp || onPageThread} onStart={(size, choices) => void begin(size, choices)} onStop={() => stop()} />
      {newest && (
        <div className="mt-10 grid gap-x-14 gap-y-10 border-t border-border pt-8 lg:grid-cols-[22rem_minmax(0,1fr)]">
          <Steps run={newest} />
          <Results run={newest} />
        </div>
      )}
      <Growth runs={runs} />
    </RoomSection>
  );
}

function useEndWithPage(running: boolean, stop: (why: Ending) => void) {
  React.useEffect(() => () => stop("left"), [stop]);
  React.useEffect(() => {
    if (!running) return;
    let timer = 0;
    const look = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") timer = window.setTimeout(() => stop("hidden"), OUT_OF_SIGHT_MS);
    };
    look();
    document.addEventListener("visibilitychange", look);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [running, stop]);
}

const never = () => () => {};

/** How fast this device is, once it has been tried out. */
function useSpeed(): number | undefined {
  const [speed, setSpeed] = React.useState<number>();
  React.useEffect(() => {
    // After the page has settled: whatever else it is doing would make the device look slow.
    const timer = window.setTimeout(() => setSpeed(speedOfDevice()), 1500);
    return () => window.clearTimeout(timer);
  }, []);
  return speed;
}

function Setup({ running, holdsUp, onStart, onStop }: {
  running: StressRun | null;
  /** Whether each build holds the page up, for want of a worker. */
  holdsUp: boolean;
  onStart: (size: Size, choices: Choice[]) => void;
  onStop: () => void;
}) {
  const phone = React.useSyncExternalStore(never, isPhone, () => false);
  const speed = useSpeed();
  const [size, setSize] = React.useState<Size>({ count: COUNTS[0], dim: DIMS[0] });
  const [picked, setPicked] = React.useState<readonly IndexKind[]>(TICKED);
  const [changed, setChanged] = React.useState<Changed>({});

  const fits = (count: number, dim: number) => !tooLarge({ count, dim }, phone);
  const resize = (next: Size) => setSize(fits(next.count, next.dim) ? next : { ...next, count: Math.max(...COUNTS.filter((count) => fits(count, next.dim))) });
  const asSet = (kind: IndexKind): Choice => ({ kind, settings: startingSettings(kind, size, changed[kind]) });
  /** Whether a phone has no room for this one, at a size it could do with others. */
  const noRoom = (kind: IndexKind) => tooLarge(size, phone, [asSet(kind)]);
  const choices = CHOICES.filter((kind) => picked.includes(kind) && !noRoom(kind)).map(asSet);
  const startButton = React.useRef<HTMLButtonElement>(null);
  const objections = choices.flatMap((choice) => objection(choice, size) ?? []);

  return (
    <div className="grid gap-x-14 gap-y-10 lg:grid-cols-[22rem_minmax(0,1fr)] xl:grid-cols-[17rem_minmax(0,1fr)] xl:gap-x-12">
      {/* On a wide screen it stays in sight while indexes beside it are ticked: each changes what it says. */}
      <div className="space-y-6 lg:sticky lg:top-40 xl:top-28 lg:self-start">
        <div>
          <h3 className="mb-2 font-semibold">How many vectors</h3>
          <SegmentedControl
            label="How many vectors" value={String(size.count)} onChange={(count) => resize({ ...size, count: Number(count) })} disabled={!!running}
            options={COUNTS.map((count) => ({ value: String(count), label: formatNumber(count), disabled: !fits(count, size.dim) }))}
          />
          {phone && <p className="mt-2 max-w-[50ch] text-sm text-fg-muted">A phone’s browser closes a page that takes too much memory. A computer can do all of them.</p>}
        </div>
        <div>
          <h3 className="mb-2 font-semibold">Numbers in each vector</h3>
          <SegmentedControl
            label="Numbers in each vector" value={String(size.dim)} onChange={(dim) => resize({ ...size, dim: Number(dim) })} disabled={!!running}
            options={DIMS.map((dim) => ({ value: String(dim), label: formatNumber(dim) }))}
          />
        </div>
        <div>
          <p className="mb-4 max-w-[50ch]">
            This takes <strong className="font-semibold">{roughTime(testTime(choices, size, speed))}</strong> and <strong className="font-semibold">{roughMemory(memoryFor(size, choices))}</strong> of memory on this device. The memory is free again
            at the end.
          </p>
          {holdsUp && (
            <Note className="mb-4" title="This page cannot build in the background">
              The page will not respond while an index is built, and “Stop” waits until that one is done.
            </Note>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button ref={startButton} variant="secondary" loading={!!running} disabled={!choices.length || objections.length > 0} onClick={() => onStart(size, choices)}>Start the stress test</Button>
            {/* It goes with the run it stops: the keyboard goes back to where the run was started. */}
            {running && <Button variant="secondary" onClick={() => { onStop(); startButton.current?.focus(); }}>Stop</Button>}
          </div>
          {!choices.length && <p className="mt-3 text-sm text-fg-muted">Choose at least one index beside the exact scan.</p>}
          {objections.map((why) => <p key={why} className="mt-3 text-sm text-fg-muted">{why}</p>)}
          {running && <Now run={running} />}
        </div>
      </div>

      <fieldset className="min-w-0">
        <legend><h3 className="font-semibold">Which indexes to build</h3></legend>
        {CHOICES.some(noRoom) && <p className="mt-1 max-w-[50ch] text-sm text-fg-muted">Those that are dimmed need more memory than a phone can spare at this size.</p>}
        {/* In two columns where there is room. Each stays as it is while something in the other is opened. */}
        <div className="mt-3 grid gap-x-10 gap-y-5 xl:grid-cols-2 xl:items-start">
          {HALVES.map((families, i) => (
            <div key={i} className="min-w-0 space-y-5 [container-type:inline-size]">
              {families.map(({ id, kinds }) => (
                <div key={id}>
                  <h4 className="border-b border-border pb-1.5 text-sm text-fg-muted">{FAMILY_WORDS[id].heading}</h4>
                  <ul className="divide-y divide-border">
                    {kinds.map((kind) => (kind === "flat" ? (
                      <li key={kind} className="flex min-h-11 items-center gap-3">
                        <CheckIcon className="h-5 w-5 shrink-0" />
                        <IndexTag kind={kind} />
                        <span className="ms-auto text-sm text-fg-muted">Always there</span>
                      </li>
                    ) : (
                      <Kind
                        key={kind} choice={asSet(kind)} size={size} speed={speed} chosen={changed[kind]} picked={picked.includes(kind)} noRoom={noRoom(kind)} disabled={!!running}
                        onPick={(on) => setPicked(on ? [...picked, kind] : picked.filter((one) => one !== kind))}
                        onChange={(chosen) => setChanged({ ...changed, [kind]: chosen })}
                      />
                    )))}
                  </ul>
                </div>
              ))}
            </div>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

const HALVES = [FAMILIES.slice(0, 3), FAMILIES.slice(3)];

/** Why the test cannot start with an index as it is set; null where it can. */
function objection({ kind, settings }: Choice, { count, dim }: Size): string | null {
  if (checkParams(recipeFor(kind), settings, count, dim).length) return `A setting of ${indexName(kind)} cannot be used as it is. Open its settings to see why.`;
  const plan = planOf({ kind, params: settings });
  return plan && !partsIn(plan).length ? `${indexName(kind)}: ${OWN_WORDS.exactScan}` : null;
}

/** One index that can be left out: a line, which opens into the settings it starts from. */
function Kind({ choice: { kind, settings }, size, speed, chosen = {}, picked, noRoom, disabled, onPick, onChange }: {
  choice: Choice;
  size: Size;
  speed: number | undefined;
  /** The settings somebody changed. */
  chosen: Changed[IndexKind];
  picked: boolean;
  noRoom: boolean;
  disabled: boolean;
  onPick: (on: boolean) => void;
  onChange: (chosen: Readonly<Record<string, number>>) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  const recipe = recipeFor(kind);
  const { count, dim } = size;
  const ticked = picked && !noRoom;
  const set = (key: string, value: number) => onChange(chosenWith(recipe, chosen, key, value, count, dim));
  return (
    <li>
      <div className="flex min-h-11 items-center justify-between gap-3">
        <Checkbox
          checked={ticked} disabled={disabled || noRoom} onChange={onPick} className="min-w-0 flex-1 sm:py-2"
          // One of the person's own that takes part is called after its parts, as it will be in the results. That says more than its usual name.
          label={kind === "custom" && ticked ? <IndexTag kind={kind} name={calledFor(kind, settings)} term={null} /> : <IndexTag kind={kind} />}
        />
        {ticked && <SettingsButton compact of={indexName(kind)} open={open} controls={id} onToggle={() => setOpen(!open)} />}
      </div>
      {ticked && (
        <div id={id} hidden={!open} className="pb-5 ps-8 pt-1">
          {open && <p className="mb-4 text-sm text-fg-muted">Builds in {roughTime(buildTime({ kind, settings }, size, speed))}.</p>}
          <div className={cn("gap-x-10 gap-y-6 [@container(min-width:48rem)]:grid-cols-2", open && "grid")}>
            {open && applying(recipe, settings).map((spec) => (spec.choices ? (
              <Part
                key={spec.key} spec={spec} value={settings[spec.key]} disabled={disabled} onChange={(value) => set(spec.key, value)}
                problem={checkParams(recipe, settings, count, dim).find(({ key }) => key === spec.key)?.message}
              />
            ) : (
              <SettingSlider
                key={spec.key} kind={kind} spec={spec} settings={settings} suggested={suggestedFor(recipe, chosen, spec.key, count, dim)} count={count} dim={dim} disabled={disabled}
                onChange={(value) => set(spec.key, value)}
              />
            )))}
          </div>
        </div>
      )}
    </li>
  );
}

/** The part of "Your own" at one station, in one line. The stations are explained where someone builds over their own passages. */
function Part({ spec: { label, choices = [] }, value, problem, disabled, onChange }: { spec: ParamSpec; value: number; problem: string | undefined; disabled: boolean; onChange: (value: number) => void }) {
  const id = React.useId();
  return (
    <Field label={label} htmlFor={id} error={problem}>
      <Select
        id={id} value={value} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))}
        options={choices.map((choice) => ({ value: choice.value, label: choice.term ? `${choice.label} (${choice.term})` : choice.label }))}
      />
    </Field>
  );
}

/** What the test is doing at this moment. */
function Now({ run: { size, steps, waits } }: { run: StressRun }) {
  const at = steps.findIndex((step) => step.status === "running");
  const step = steps[at];
  const waiting = "waiting for another index in this tab to be built or measured";
  const doing = { starting: "starting", waiting, building: "being built", measuring: "being measured" };
  const vectors = `${formatNumber(size.count)} vectors`;
  const label = step?.doing ? `${calledFor(step.kind, step.settings)}, ${at + 1} of ${steps.length}: ${doing[step.doing]}` : waits ? `${vectors}: ${waiting}` : `Making ${vectors}`;
  const known = step?.doing === "building" || step?.doing === "measuring";
  return (
    <div className="mt-6">
      <ProgressBar value={known ? step.progress : null} label={label} />
      <p className="mt-2 min-h-5 text-sm text-fg-muted">{step?.left ? `This one takes ${roughTime(step.left)} more. ` : ""}Until the test is over, your own indexes further up wait for their turn.</p>
    </div>
  );
}
