import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { StepPart, Thread, ThreadStep } from "@/components/ui/Thread";

const step = (name: string) => screen.getByRole("button", { name });
const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;

function Answer({ remember }: { remember?: string }) {
  return (
    <Thread title="How this answer was made" remember={remember}>
      <ThreadStep id="words" n={1} name="Word search" term="BM25" explanation={{ text: "Compares words." }} result="12 passages">
        <StepPart title="What came out"><input aria-label="Find in the list" /></StepPart>
      </ThreadStep>
      <ThreadStep id="meaning" n={2} name="Meaning search"><p>Near in meaning</p></ThreadStep>
      <ThreadStep id="fusion" n={3} name="Joining both lists" result="26 passages" />
    </Thread>
  );
}

beforeEach(() => window.localStorage.clear());

describe("Thread", () => {
  it("is a named list of steps, each closed to one line until it is pressed", () => {
    render(<Answer />);
    expect(within(screen.getByRole("list", { name: "How this answer was made" })).getAllByRole("listitem")).toHaveLength(3);
    expect(step("Word search")).toHaveAttribute("aria-expanded", "false");
    expect(step("Word search")).toHaveAccessibleDescription("12 passages");
    expect(screen.queryByText("What came out")).toBeNull();

    fireEvent.click(step("Word search"));
    expect(step("Word search")).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(step("Word search").getAttribute("aria-controls")!)).toContainElement(screen.getByText("What came out"));
    expect(screen.getByText("What came out")).toBeVisible();

    fireEvent.click(step("Word search"));
    expect(step("Word search")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("What came out")).not.toBeVisible();
  });

  it("keeps what was typed in a step that is closed and opened again", () => {
    render(<Answer />);
    fireEvent.click(step("Word search"));
    fireEvent.change(screen.getByLabelText("Find in the list"), { target: { value: "leave" } });
    fireEvent.click(step("Word search"));
    fireEvent.click(step("Word search"));
    expect(screen.getByLabelText("Find in the list")).toHaveValue("leave");
  });

  it("has nothing to press on a step with nothing inside", () => {
    render(<Answer />);
    expect(screen.queryByRole("button", { name: "Joining both lists" })).toBeNull();
    expect(row("Joining both lists")).toHaveTextContent("26 passages");
  });

  it("shows what is in a fixed step for good, under the heading that the page has for it", () => {
    render(
      <>
        <h2 id="own">With your own files</h2>
        <Thread labelledBy="own">
          <ThreadStep fixed id="load" n={1} name="Load them" result="Any file."><p>Four files</p></ThreadStep>
          <ThreadStep fixed id="ask" n={2} name="Ask" result="In plain words."><p>An answer</p></ThreadStep>
        </Thread>
      </>,
    );
    expect(within(screen.getByRole("list", { name: "With your own files" })).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["With your own files", "Load them", "Ask"]);
    for (const [name, inside] of [["Load them", "Four files"], ["Ask", "An answer"]]) expect(row(name)).toContainElement(screen.getByText(inside));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("explains a term without opening its step", () => {
    render(<Answer />);
    fireEvent.click(screen.getByRole("button", { name: "BM25: what it means" }));
    expect(screen.getByRole("dialog", { name: "Word search (BM25)" })).toHaveTextContent("Compares words.");
    expect(step("Word search")).toHaveAttribute("aria-expanded", "false");
  });

  it("opens and closes every step at once", () => {
    render(<Answer />);
    fireEvent.click(step("Expand all steps"));
    expect(step("Word search")).toHaveAttribute("aria-expanded", "true");
    expect(step("Meaning search")).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(step("Collapse all steps"));
    expect(step("Word search")).toHaveAttribute("aria-expanded", "false");
    expect(step("Meaning search")).toHaveAttribute("aria-expanded", "false");
  });
});

describe("what opens every step", () => {
  const answer = (about?: string) => (
    <Thread title="How this answer was made">
      <ThreadStep id="words" n={1} name="Word search" status={about ? "done" : "running"} about={about} />
      <ThreadStep id="meaning" n={2} name="Meaning search" status={about ? "done" : "waiting"} about={about} />
    </Thread>
  );

  it("has its room before the steps can be opened, so that it moves nothing when it comes", () => {
    const { rerender } = render(answer());
    expect(step("Expand all steps")).toHaveClass("invisible");
    rerender(answer("Compares the words."));
    expect(step("Expand all steps")).not.toHaveClass("invisible");
  });

  it("is not there for a single step", () => {
    render(<Thread title="How it was read"><ThreadStep id="read" n={1} name="Read" about="As plain text." /></Thread>);
    expect(screen.queryByRole("button", { name: "Expand all steps" })).toBeNull();
  });

  it("leaves no empty line over a thread without a title of its own, unless its steps open", () => {
    const build = (about?: string) => (
      <Thread title="The build, step by step" titleHidden>
        <ThreadStep id="sort" n={1} name="Sort" result="12 cells" about={about} />
        <ThreadStep id="list" n={2} name="List" result="300 passages" about={about} />
      </Thread>
    );
    const { rerender } = render(build());
    expect(screen.queryByRole("button", { name: "Expand all steps" })).toBeNull();
    rerender(build("What the step does."));
    expect(step("Expand all steps")).not.toHaveClass("invisible");
  });
});

describe("Thread, remembered", () => {
  it("opens the same steps on the next visit, every one of them", () => {
    const { unmount } = render(<Answer remember="answer" />);
    fireEvent.click(step("Expand all steps"));
    unmount();
    render(<Answer remember="answer" />);
    expect(step("Word search")).toHaveAttribute("aria-expanded", "true");
    expect(step("Meaning search")).toHaveAttribute("aria-expanded", "true");
  });

  it("keeps threads with different names apart, and stores nothing for one without a name", () => {
    const { unmount } = render(<Answer remember="answer" />);
    fireEvent.click(step("Word search"));
    unmount();
    const other = render(<Answer remember="file" />);
    expect(step("Word search")).toHaveAttribute("aria-expanded", "false");
    other.unmount();
    window.localStorage.clear();
    render(<Answer />);
    fireEvent.click(step("Word search"));
    expect(window.localStorage.length).toBe(0);
  });

  it("still opens where the browser refuses storage, or holds something else under the name", () => {
    window.localStorage.setItem("rag_steps_answer", "[not json");
    const refuse = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    const uncaught = vi.fn((e: ErrorEvent) => e.preventDefault());
    window.addEventListener("error", uncaught);
    render(<Answer remember="answer" />);
    fireEvent.click(step("Word search"));
    expect(step("Word search")).toHaveAttribute("aria-expanded", "true");
    expect(refuse).toHaveBeenCalled();
    expect(uncaught).not.toHaveBeenCalled();
    window.removeEventListener("error", uncaught);
    refuse.mockRestore();
  });
});

describe("ThreadStep", () => {
  it("leaves the decision to a caller that controls it", () => {
    const onOpenChange = vi.fn();
    const at = (open: boolean) => <Thread title="Run"><ThreadStep id="a" n={1} name="Cutting" open={open} onOpenChange={onOpenChange}><p>Inside</p></ThreadStep></Thread>;
    const { rerender } = render(at(false));
    fireEvent.click(step("Cutting"));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(step("Cutting")).toHaveAttribute("aria-expanded", "false");
    rerender(at(true));
    expect(screen.getByText("Inside")).toBeVisible();
  });

  it("says in words how each step stands", () => {
    render(
      <Thread title="Run">
        <ThreadStep id="a" n={1} name="Reading" status="done" result="42 pages" />
        <ThreadStep id="b" n={2} name="Cutting" status="running" />
        <ThreadStep id="c" n={3} name="Tables" status="skipped" result="The file has none." />
        <ThreadStep id="d" n={4} name="Pictures" status="failed" result="Page 9 could not be opened." />
        <ThreadStep id="e" n={5} name="Index" status="waiting" />
      </Thread>,
    );
    expect(row("Reading")).toHaveTextContent("Done. 42 pages");
    expect(row("Cutting")).toHaveTextContent("Running. Working");
    expect(row("Tables")).toHaveTextContent("Did not run. The file has none.");
    expect(row("Pictures")).toHaveTextContent("Failed. Page 9 could not be opened.");
    expect(row("Index")).toHaveTextContent("Not started.");
  });

  it("says it in the page's own words where those are truer, in sight and not only for screen readers", () => {
    render(
      <Thread title="Run">
        <ThreadStep id="a" n={1} name="Graph" status="skipped" standing="Stopped." result="It was 40% built." />
        <ThreadStep id="b" n={2} name="Clusters" status="done" standing="Kept from last time." />
      </Thread>,
    );
    expect(row("Graph")).toHaveTextContent("Stopped. It was 40% built.");
    expect(row("Graph")).not.toHaveTextContent("Did not run.");
    expect(screen.getByText("Stopped.")).not.toHaveClass("sr-only");
    expect(screen.getByText("Kept from last time.")).not.toHaveClass("sr-only");
  });

  it("keeps its name beside its number, however many lines its result takes", () => {
    render(<Answer />);
    // The two share a row, which is as tall as the longer one.
    expect(step("Word search").closest(".thread-head > div")).toHaveClass("self-start");
  });

  it("leaves room for the focus ring of what stands at either edge of it", () => {
    render(<Answer />);
    fireEvent.click(step("Word search"));
    // Clipped and not hidden: that would make it a thing of its own that scrolls, and what is to stay in sight in it would not.
    const crops = screen.getByText("What came out").closest(".overflow-clip");
    expect(crops).toHaveClass("-mx-1", "px-1"); // the room has to be inside of what crops, not inside of that
  });

  it("has an address people can be sent to, which takes the focus", () => {
    render(<Thread title="Run"><ThreadStep id="merge" anchor="step-merge" n={1} name="Joining both lists" /><ThreadStep id="read" n={2} name="Reading" /></Thread>);
    const place = document.getElementById("step-merge");
    expect(place).toBe(row("Joining both lists"));
    act(() => place!.focus());
    expect(place).toHaveFocus();
    expect(row("Reading")).not.toHaveAttribute("id");
    expect(row("Reading")).not.toHaveAttribute("tabindex");
  });
});

describe("the title of a Thread", () => {
  it("can be as large as that of a chapter", () => {
    const { rerender } = render(<Thread title="When you ask"><li /></Thread>);
    expect(screen.getByRole("heading", { level: 2, name: "When you ask" })).toHaveClass("text-[1.625rem]");
    rerender(<Thread title="When you ask" large><li /></Thread>);
    expect(screen.getByRole("heading", { level: 2, name: "When you ask" })).toHaveClass("text-[1.75rem]", "sm:text-[2rem]");
  });
});
