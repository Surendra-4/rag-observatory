import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Experiments } from "@/components/learn/Experiments";
import { GuideStrip } from "@/components/learn/GuideStrip";
import { guideKey, tick } from "@/components/learn/progress";
import { ToastProvider } from "@/components/ui/Toast";
import { setToken } from "@/lib/auth/token";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { signInAs } from "../../setup/accountServer";
import { NOWHERE, READERS, at, press } from "./stage";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => READERS.member }));

const IDS = LAB_GUIDE.map(({ id }) => id);

/** The strip as another room has it, beside the experiments as How it works has them. */
const open = () => render(<ToastProvider><main id="main" tabIndex={-1}><GuideStrip /><Experiments arrival={NOWHERE} /></main></ToastProvider>);

const strip = () => screen.queryByRole("complementary", { name: "The next experiment" });
const experiment = (id: string) => within(at(`experiment-${id}`));
const doneBox = (id: string) => experiment(id).getByRole("checkbox", { name: "I have done this" });
const stripBox = () => screen.getByRole("checkbox", { name: "Show the next experiment in Ask and Indexes" });
const store = (kept: string, account = "asha") => window.localStorage.setItem(guideKey(account), kept);

beforeEach(() => signInAs("asha"));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  signInAs("asha");
  tick(IDS[0], false); // stored again, where a test had the browser store nothing
  setToken(null);
  window.localStorage.clear();
});

describe("the experiments", () => {
  it("each say what to do, where, and what to notice", () => {
    open();
    press(screen.getByRole("button", { name: "Open every step" }));
    for (const { id, title, learn, room, steps, notice } of LAB_GUIDE) {
      const said = at(`experiment-${id}`);
      for (const text of [title, learn, ...steps, notice]) expect(said).toHaveTextContent(text);
      expect(experiment(id).getByRole("link", { name: `Go to ${room.name}` })).toHaveAttribute("href", room.href);
    }
  });

  it("are ticked off one by one, and stay so when the reader comes back", () => {
    open();
    expect(screen.getByText("0 of 6 done, kept in this browser.")).toBeInTheDocument();
    press(doneBox(IDS[0]));
    expect(screen.getByText("1 of 6 done, kept in this browser.")).toBeInTheDocument();
    expect(at(`experiment-${IDS[0]}`)).toHaveTextContent("Done.");
    cleanup();
    open();
    expect(screen.getByText("1 of 6 done, kept in this browser.")).toBeInTheDocument();
    press(screen.getByRole("button", { name: "Open every step" }));
    expect(doneBox(IDS[0])).toBeChecked();
    press(doneBox(IDS[0]));
    expect(screen.getByText("0 of 6 done, kept in this browser.")).toBeInTheDocument();
  });

  it("are ticked for one account: whoever signs in after it in the same browser begins at their own", () => {
    store(JSON.stringify({ done: IDS.slice(0, 2), stripAway: true }), "ben");
    open();
    press(doneBox(IDS[0]));
    act(() => signInAs("ben"));
    expect(screen.getByText("2 of 6 done, kept in this browser.")).toBeInTheDocument();
    expect(strip()).toBeNull();
    act(() => signInAs("cleo"));
    expect(screen.getByText("0 of 6 done, kept in this browser.")).toBeInTheDocument();
    expect(strip()).toHaveTextContent("Experiment 1 of 6");
    act(() => signInAs("asha"));
    expect(screen.getByText("1 of 6 done, kept in this browser.")).toBeInTheDocument();
  });

  it("begin with the next one open, and ticking it opens and closes nothing", () => {
    store(JSON.stringify({ done: [IDS[0]] }));
    open();
    const opened = () => IDS.filter((id) => within(at(`experiment-${id}`)).queryByRole("button", { expanded: true }));
    expect(opened()).toEqual([IDS[1]]);
    press(doneBox(IDS[1]));
    expect(opened()).toEqual([IDS[1]]);
  });

  it("follow what was done in another tab", () => {
    open();
    act(() => {
      store(JSON.stringify({ done: IDS.slice(0, 3), stripAway: false }));
      window.dispatchEvent(new StorageEvent("storage", { key: guideKey("asha") }));
    });
    expect(screen.getByText("3 of 6 done, kept in this browser.")).toBeInTheDocument();
    expect(strip()).toHaveTextContent("Experiment 4 of 6");
  });

  it.each(["{oops", "null", '"done"', '{"done":"all"}'])("begin at nothing where %s is stored", (kept) => {
    store(kept);
    open();
    expect(screen.getByText("0 of 6 done, kept in this browser.")).toBeInTheDocument();
    expect(strip()).toHaveTextContent("Experiment 1 of 6");
  });

  it("know only the experiments there are", () => {
    store(JSON.stringify({ done: ["one-that-was-dropped", IDS[1], IDS[1]] }));
    open();
    expect(screen.getByText("1 of 6 done, kept in this browser.")).toBeInTheDocument();
  });

  it("can be ticked for as long as the page lasts in a browser that stores nothing, there too for one account", () => {
    const refuse = () => { throw new DOMException("denied", "SecurityError"); };
    vi.spyOn(window.localStorage, "getItem").mockImplementation(refuse);
    vi.spyOn(window.localStorage, "setItem").mockImplementation(refuse);
    open();
    press(doneBox(IDS[0]));
    expect(screen.getByText("1 of 6 done, kept in this browser.")).toBeInTheDocument();
    expect(strip()).toHaveTextContent("Experiment 2 of 6");
    act(() => signInAs("ben"));
    expect(screen.getByText("0 of 6 done, kept in this browser.")).toBeInTheDocument();
  });
});

describe("the strip", () => {
  it("names the first experiment not done yet and leads to it", () => {
    store(JSON.stringify({ done: [IDS[0], IDS[2]] }));
    open();
    expect(strip()).toHaveTextContent(`Experiment 2 of 6: ${LAB_GUIDE[1].title}`);
    expect(within(strip()!).getByRole("link", { name: LAB_GUIDE[1].title })).toHaveAttribute("href", `/learn#experiment-${IDS[1]}`);
    press(doneBox(IDS[1]));
    expect(strip()).toHaveTextContent(`Experiment 4 of 6: ${LAB_GUIDE[3].title}`);
  });

  it("is gone once all are done", () => {
    store(JSON.stringify({ done: IDS }));
    open();
    expect(strip()).toBeNull();
  });

  it("is put away for good, says where the experiments are, and leaves the focus on the page", () => {
    open();
    press(within(strip()!).getByRole("button", { name: "Put the experiments away" }));
    expect(strip()).toBeNull();
    expect(screen.getByText("The experiments are still in How it works")).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveFocus();
    cleanup();
    open();
    expect(strip()).toBeNull();
    expect(stripBox()).not.toBeChecked();
  });

  it("comes back when the reader asks for it in How it works, with nothing lost", () => {
    store(JSON.stringify({ done: [IDS[0]], stripAway: true }));
    open();
    press(stripBox());
    expect(strip()).toHaveTextContent("Experiment 2 of 6");
    press(stripBox());
    expect(strip()).toBeNull();
  });
});
