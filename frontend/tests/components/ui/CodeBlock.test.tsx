import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { CodeBlock, CopyButton } from "@/components/ui/CodeBlock";

const TEXT = "Answer from these. [1] Five days carry over. [2] The rest is lost.";
const marked = (container: HTMLElement) => [...container.querySelectorAll("mark")].map((m) => m.textContent);
const clipboard = (writeText: () => Promise<void>) => vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText);

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("CodeBlock", () => {
  it("shows the text as it is, with the evidence marked", () => {
    const { container } = render(<CodeBlock label="The prompt" text={TEXT} marks={[{ start: 45, end: 66 }, { start: 19, end: 44 }]} />);
    expect(container.querySelector("pre")!.textContent).toBe(TEXT);
    expect(marked(container)).toEqual(["[1] Five days carry over.", "[2] The rest is lost."]);
  });

  it("joins marks that overlap and drops what lies outside the text", () => {
    const { container } = render(<CodeBlock label="The prompt" text={TEXT} marks={[{ start: 19, end: 30 }, { start: 25, end: 44 }, { start: 60, end: 900 }, { start: 200, end: 300 }, { start: 8, end: 8 }]} />);
    expect(marked(container)).toEqual(["[1] Five days carry over.", " lost."]);
    expect(container.querySelector("pre")!.textContent).toBe(TEXT);
  });

  it("leaves the blank lines of the evidence unmarked, where a mark would be a sliver beside nothing", () => {
    const text = "[1] \n# Notes\n\n## What it is\n  \n\nPlants\nneed light.\n\n[2] ";
    const { container } = render(<CodeBlock label="The prompt" text={text} marks={[{ start: 4, end: text.indexOf("[2]") }]} />);
    expect(marked(container)).toEqual(["# Notes", "## What it is", "Plants\nneed light."]);
    expect(container.querySelector("pre")!.textContent).toBe(text);
  });

  it("offers the rest only when there is more than fits", () => {
    const { unmount } = render(<CodeBlock label="The prompt" text={TEXT} />);
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
    unmount();
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
    const { container } = render(<CodeBlock label="The prompt" text={TEXT} lines={5} />);
    const pre = container.querySelector("pre")!;
    expect(pre.style.maxHeight).toBe("7.5rem");
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(pre.style.maxHeight).toBe("");
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  });
});

describe("CopyButton", () => {
  it("says that it copied, then offers it again", async () => {
    vi.useFakeTimers();
    const write = clipboard(() => Promise.resolve());
    render(<CopyButton text={TEXT} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy" })); });
    expect(write).toHaveBeenCalledWith(TEXT);
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Copied.");
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("says when it could not", async () => {
    clipboard(() => Promise.reject(new Error("denied")));
    render(<CopyButton text={TEXT} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy" })); });
    expect(screen.getByRole("button", { name: "Not copied" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("It could not be copied.");
  });
});
