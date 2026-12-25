"use client";

import * as React from "react";

export type Playback = {
  /** How many steps of the search are shown: all of them until someone plays it. */
  at: number;
  playing: boolean;
  toggle: () => void;
  seek: (at: number) => void;
};

/**
 * Plays a search step by step. `pace` gives the milliseconds before a step is taken. A search is shown whole at first, so
 * it can be read without playing it; pressing play then starts at the beginning. `search` is what makes it this one: when
 * any part of it is another, so is the search.
 */
export function usePlayback(length: number, pace: (step: number) => number, search: readonly unknown[]): Playback {
  const [state, setState] = React.useState({ at: length, playing: false, of: search });
  if (search.some((part, i) => !Object.is(part, state.of[i]))) setState({ at: length, playing: false, of: search });
  const at = Math.min(state.at, length);
  const latest = React.useRef({ at, pace });
  React.useLayoutEffect(() => { latest.current = { at, pace }; });

  React.useEffect(() => {
    if (!state.playing) return;
    let step = latest.current.at;
    let waited = 0;
    let last = performance.now();
    let ticking = 0;
    const tick = (now: number) => {
      waited += Math.min(now - last, 100); // a tab that was out of sight goes on from where it was
      last = now;
      const before = step;
      while (step < length && waited >= latest.current.pace(step)) waited -= latest.current.pace(step++);
      if (step !== before) setState((now) => ({ ...now, at: step, playing: step < length }));
      if (step < length) ticking = requestAnimationFrame(tick);
    };
    ticking = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(ticking);
  }, [state.playing, length]);

  return {
    at,
    playing: state.playing,
    toggle: () => setState((now) => ({ ...now, playing: !now.playing, at: !now.playing && now.at >= length ? 0 : now.at })),
    seek: (step) => setState((now) => ({ ...now, playing: false, at: Math.min(Math.max(step, 0), length) })),
  };
}
