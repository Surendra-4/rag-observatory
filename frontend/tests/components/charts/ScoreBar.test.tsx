import * as React from "react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LineKey, ScoreBar } from "@/components/charts/ScoreBar";

/** The length of the bar, or null if there is none. The first rect is the track. */
function bar(ui: React.ReactElement): string | null {
  return render(ui).container.querySelectorAll("rect")[1]?.getAttribute("width") ?? null;
}

describe("ScoreBar", () => {
  it("draws a share from zero and prints it", () => {
    expect(bar(<ScoreBar label="Recall" share={0.944} />)).toBe("94.39999999999999%");
    expect(bar(<ScoreBar label="Recall" share={0} />)).toBeNull();
  });

  it("draws a time against the longest one, and nothing against nothing", () => {
    expect(bar(<ScoreBar label="Time" ms={5} max={20} />)).toBe("25%");
    expect(bar(<ScoreBar label="Time" ms={0} max={0} />)).toBeNull();
  });

  it("draws a count against the most on show, and prints an average as a whole number", () => {
    expect(bar(<ScoreBar label="Compared" count={75} max={300} />)).toBe("25%");
    expect(bar(<ScoreBar label="Compared" count={0} max={0} />)).toBeNull();
    expect(render(<ScoreBar label="Compared" count={38.7} max={300} />).container.textContent).toBe("Compared: 39");
  });

  it("draws a score between the lowest and the highest on show, also below zero", () => {
    expect(bar(<ScoreBar label="Score" score={1} max={4} min={-2} />)).toBe("50%");
    expect(bar(<ScoreBar label="Score" score={0.03} max={0.03} min={0.03} />)).toBe("100%");
  });

  it("never draws outside its room", () => {
    expect(bar(<ScoreBar label="Score" score={9} max={4} />)).toBe("100%");
  });

  it("says in text what the number is, and what the line across it is", () => {
    const said = (ui: React.ReactElement) => render(ui).container.textContent;
    expect(said(<ScoreBar label="Recall of Graph" share={0.968} against={{ name: "the exact scan", share: 1 }} />)).toBe("Recall of Graph: 96.8%, the exact scan 100%");
    expect(said(<ScoreBar label="Time" ms={0.085} max={2} against={{ name: "the exact scan", ms: 1.4 }} />)).toBe("Time: 0.085 ms, the exact scan 1.4 ms");
    expect(said(<ScoreBar label="Compared" count={1204.6} max={16_129} against={{ name: "the exact scan", count: 16_129 }} />)).toBe("Compared: 1,205, the exact scan 16,129");
    expect(said(<ScoreBar label="Second reading" score={-4.87} max={7} min={-5} />)).toBe("Second reading: −4.87");
  });

  it("puts the line of another number where that one lies on the same bar", () => {
    const line = (ui: React.ReactElement) => render(ui).container.querySelector("svg svg")!.getAttribute("x");
    expect(line(<ScoreBar label="Recall" share={0.5} against={{ name: "the exact scan", share: 1 }} />)).toBe("100%");
    expect(line(<ScoreBar label="Time" ms={8} max={8} against={{ name: "the exact scan", ms: 2 }} />)).toBe("25%");
    expect(line(<ScoreBar label="Compared" count={400} max={400} against={{ name: "the exact scan", count: 300 }} />)).toBe("75%");
  });
});

describe("the words for the line", () => {
  const seen = (one: React.ReactElement) => [...render(one).container.querySelectorAll("span")].filter((span) => /the exact scan/.test(span.textContent!)).at(-1)!;
  const memory = { label: "Memory", bytes: 48_000, max: 1_536_000, against: { name: "the exact scan", bytes: 1_536_000 } };

  it("are for screen readers alone where a key says them for all bars, and for everyone where a bar says them itself", () => {
    expect(seen(<ScoreBar {...memory} />)).toHaveClass("sr-only");
    expect(seen(<ScoreBar {...memory} spelledOut />)).not.toHaveClass("sr-only");
  });

  it("are read out the same way either time", () => {
    for (const spelledOut of [true, false]) expect(render(<ScoreBar {...memory} spelledOut={spelledOut} />).container.textContent).toBe("Memory: 47 KB, the exact scan 1.5 MB");
  });
});

describe("LineKey", () => {
  it("shows the line of `against` as the bars draw it, and names it", () => {
    const lineOf = (ui: React.ReactElement) => {
      const { y, width, height, fill } = Object.fromEntries([...render(ui).container.querySelector("svg svg rect")!.attributes].map(({ name, value }) => [name, value]));
      return { y, width, height, fill };
    };
    expect(lineOf(<LineKey />)).toEqual(lineOf(<ScoreBar label="Recall" share={0.9} against={{ name: "the exact scan", share: 1 }} />));
    expect(render(<LineKey />).container.textContent).toBe("Exact scan");
  });

  it("is only for the eye, as each bar says by itself where the exact scan lies", () => {
    expect(render(<LineKey />).container.firstElementChild).toHaveAttribute("aria-hidden", "true");
  });
});
