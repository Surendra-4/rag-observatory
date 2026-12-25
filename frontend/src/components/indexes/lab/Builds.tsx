"use client";

import * as React from "react";
import { intoView } from "@/components/citations/intoView";
import type { Settings } from "@/lib/lab/parts";
import type { IndexKind } from "@/lib/lab/types";
import { useBuilding, type Asked, type From, type Going } from "./Building";
import { useLabRoom } from "./room";
import { useLasting } from "./useLasting";

type BuildsValue = {
  /** What was chosen of the settings of a kind, also while it is closed. */
  chosenOf: (kind: IndexKind) => Settings;
  choose: (kind: IndexKind, settings: Settings) => void;
  /** Puts these choices into "Your own", and leads there. */
  openOwn: (settings: Settings) => void;
  /** How the latest build stands at the place it was asked for. */
  asked: (from: From) => Asked;
  /** Builds again what went with the vectors it was built over. */
  again: () => void;
};

const BuildsContext = React.createContext<BuildsValue | null>(null);
const NOTHING_CHOSEN: Settings = {};

/** What the room's main action, "Build an index" and "Your own" share: the settings that were chosen, and the one build that can go on at a time. */
export function Builds({ children }: { children: React.ReactNode }) {
  const { building } = useLabRoom();
  const lasting = useLasting(!!building);
  const going: Going = building && (lasting ? "lasting" : "begun");
  const { start, again, from: latest, error, built } = useBuilding();
  const [chosen, setChosen] = React.useState<Partial<Record<IndexKind, Settings>>>({});
  const choose = (kind: IndexKind, settings: Settings) => setChosen((all) => ({ ...all, [kind]: settings }));
  const value: BuildsValue = {
    chosenOf: (kind) => chosen[kind] ?? NOTHING_CHOSEN,
    choose,
    openOwn: (settings) => {
      choose("custom", settings);
      const section = document.getElementById("your-own");
      intoView(section, "start");
      section?.focus({ preventScroll: true });
    },
    asked: (from) => {
      const here = from === latest;
      return { start: (request) => start(request, from), going: here ? going : null, error: here ? error : null, built: here && built };
    },
    again,
  };
  return <BuildsContext.Provider value={value}>{children}</BuildsContext.Provider>;
}

/** Throws outside the provider. */
export function useBuilds(): BuildsValue {
  const value = React.useContext(BuildsContext);
  if (!value) throw new Error("useBuilds needs a Builds around it.");
  return value;
}
