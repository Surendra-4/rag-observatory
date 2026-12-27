import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Popover } from "@/components/ui/Popover";
import { Sheet } from "@/components/ui/Sheet";
import { Term } from "@/components/ui/Term";

const EXPLAINED = { text: "Finds passages that share exact words.", more: "/learn/word-search" };
const pill = () => screen.getByRole("button", { name: "BM25: what it means" });
const press = (target: Element) => { fireEvent.pointerDown(target); fireEvent.click(target); };

function onAPhone() {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("max-width: 39.9375rem"), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
  }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Term", () => {
  it("is only the name and the word where there is no explanation", () => {
    render(<Term name="Word search" term="BM25" />);
    expect(screen.getByText("Word search")).toBeInTheDocument();
    expect(screen.getByText("BM25")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("opens its explanation on a press, never on hover alone", () => {
    render(<Term name="Word search" term="BM25" explanation={EXPLAINED} />);
    fireEvent.pointerEnter(pill());
    fireEvent.mouseOver(pill());
    expect(screen.queryByRole("dialog")).toBeNull();

    press(pill());
    const panel = screen.getByRole("dialog", { name: "Word search (BM25)" });
    expect(panel).toHaveTextContent("Finds passages that share exact words.");
    expect(within(panel).getByRole("link", { name: "Read more" })).toHaveAttribute("href", "/learn/word-search");
    expect(pill()).toHaveAttribute("aria-expanded", "true");
    expect(pill()).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveFocus();
  });

  it("closes on Escape and gives the focus back", () => {
    render(<Term name="Word search" term="BM25" explanation={EXPLAINED} />);
    press(pill());
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pill()).toHaveFocus();
    expect(pill()).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on a press outside it and on a second press of the word, not on a press inside", () => {
    render(<><p>Elsewhere</p><Term name="Word search" term="BM25" explanation={EXPLAINED} /></>);
    press(pill());
    press(screen.getByText("Finds passages that share exact words."));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    press(screen.getByText("Elsewhere"));
    expect(screen.queryByRole("dialog")).toBeNull();
    press(pill());
    press(pill());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("comes up from the bottom as a modal sheet on a phone, with a button to close it", () => {
    onAPhone();
    render(<Term name="Word search" term="BM25" explanation={EXPLAINED} />);
    press(pill());
    const sheet = screen.getByRole("dialog", { name: "Word search (BM25)" });
    expect(sheet.tagName).toBe("DIALOG");
    expect(sheet).toHaveAttribute("open");
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pill()).toHaveFocus();
  });
});

describe("where a panel goes", () => {
  type Place = { left: number; top: number };
  /** In a window of 1000 by 800 pixels, opens a panel 300 wide from a button of 80 by 40. */
  function open(at: Place, { align, tall = 200, turned = false }: { align?: "start" | "end"; tall?: number; turned?: boolean } = {}) {
    const sizes = { clientWidth: 1000, clientHeight: 800, offsetWidth: 300, scrollHeight: tall };
    for (const [name, size] of Object.entries(sizes)) vi.spyOn(HTMLElement.prototype, name as keyof typeof sizes, "get").mockReturnValue(size);
    const { unmount } = render(<div style={{ direction: turned ? "rtl" : "ltr" }}><Popover title="Why" align={align} trigger={<button>Why?</button>}><p>Because.</p></Popover><input /></div>);
    const button = screen.getByRole("button", { name: "Why?" });
    const put = ({ left, top }: Place) => { button.getBoundingClientRect = () => new DOMRect(left, top, 80, 40); };
    put(at);
    press(button);
    const place = () => {
      const { left, top, bottom, maxHeight } = screen.getByRole("dialog").style;
      return { left, top, bottom, maxHeight };
    };
    return { button, put, place, unmount };
  }
  const placed = (...how: Parameters<typeof open>) => {
    const { place, unmount } = open(...how);
    const at = place();
    unmount();
    return at;
  };

  it("is under its button, as high as there is room to the edge of the window", () => {
    expect(placed({ left: 200, top: 100 })).toEqual({ left: "200px", top: "148px", bottom: "auto", maxHeight: "640px" });
  });

  it("is over its button where it does not fit under it and there is more room above", () => {
    expect(placed({ left: 200, top: 700 })).toEqual({ left: "200px", top: "auto", bottom: "108px", maxHeight: "680px" });
    expect(placed({ left: 200, top: 500 })).toMatchObject({ top: "548px", bottom: "auto" }); // it fits
    expect(placed({ left: 200, top: 300 }, { tall: 900 })).toMatchObject({ top: "348px", maxHeight: "440px" }); // it fits nowhere, and scrolls
  });

  it("lines up with the edge of its button that was asked for, where the text runs from the right too", () => {
    const left = (how: Parameters<typeof open>[1]) => placed({ left: 500, top: 100 }, how).left;
    expect([left({}), left({ align: "end" })]).toEqual(["500px", "280px"]);
    expect([left({ turned: true }), left({ align: "end", turned: true })]).toEqual(["280px", "500px"]);
  });

  it("stays inside the window at either side", () => {
    expect(placed({ left: 900, top: 100 }).left).toBe("688px");
    expect(placed({ left: 4, top: 100 }).left).toBe("12px");
  });

  it("goes with its button when the page scrolls or the window changes, and closes once the button is out of sight", () => {
    const { button, put, place } = open({ left: 200, top: 100 });
    put({ left: 200, top: 60 });
    fireEvent.scroll(document);
    expect(place()).toMatchObject({ left: "200px", top: "108px" });
    put({ left: 260, top: 60 });
    fireEvent(window, new Event("resize"));
    expect(place()).toMatchObject({ left: "260px", top: "108px" });
    put({ left: 260, top: -41 });
    fireEvent.scroll(document);
    expect(screen.queryByRole("dialog")).toBeNull();
    put({ left: 260, top: 60 });
    press(button);
    put({ left: 260, top: 801 });
    fireEvent.scroll(document);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("gives the focus to what is pressed outside, or back to its button if that takes none", () => {
    vi.useFakeTimers();
    const { button } = open({ left: 200, top: 100 });
    const field = screen.getByRole("textbox");
    fireEvent.pointerDown(field);
    expect(screen.queryByRole("dialog")).toBeNull();
    field.focus(); // as the browser does after the press
    vi.runAllTimers();
    expect(field).toHaveFocus();
    press(button);
    fireEvent.pointerDown(document.body);
    button.blur();
    vi.runAllTimers();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button).toHaveFocus();
  });

  it("closes when the focus goes elsewhere by itself", () => {
    open({ left: 200, top: 100 });
    act(() => screen.getByRole("textbox").focus());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("textbox")).toHaveFocus();
  });
});

describe("Popover", () => {
  it("lets its content close it", () => {
    render(<Popover title="Why" trigger={<button>Why?</button>}>{(close) => <button onClick={close}>Understood</button>}</Popover>);
    press(screen.getByRole("button", { name: "Why?" }));
    press(screen.getByRole("button", { name: "Understood" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Why?" })).toHaveFocus();
  });

  it("closes when the Tab key leaves it, and goes on from its button", () => {
    render(<Popover title="Why" trigger={<button>Why?</button>}><a href="/a">First</a><a href="/b">Last</a></Popover>);
    press(screen.getByRole("button", { name: "Why?" }));
    screen.getByText("First").focus();
    fireEvent.keyDown(screen.getByText("First"), { key: "Tab" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    screen.getByText("Last").focus();
    // Not held back: from the button, the browser itself moves on to what comes next.
    expect(fireEvent.keyDown(screen.getByText("Last"), { key: "Tab" })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Why?" })).toHaveFocus();
  });

  it("closes one layer for each Escape, the newest first", () => {
    render(<Popover title="Why" trigger={<button>Why?</button>}><Term name="Word search" term="BM25" explanation={EXPLAINED} /></Popover>);
    press(screen.getByRole("button", { name: "Why?" }));
    press(pill());
    expect(screen.getAllByRole("dialog")).toHaveLength(2);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Why" })).toBeInTheDocument();
    expect(pill()).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes one layer for each press of a phone's own way back, the newest first", () => {
    onAPhone();
    render(<Popover title="Why" trigger={<button>Why?</button>}><Term name="Word search" term="BM25" explanation={EXPLAINED} /></Popover>);
    press(screen.getByRole("button", { name: "Why?" }));
    press(pill());
    const back = (name: string) => fireEvent(screen.getByRole("dialog", { name }), new Event("cancel", { cancelable: true }));
    expect(back("Word search (BM25)")).toBe(false); // the browser leaves the closing to the page
    expect(screen.getAllByRole("dialog").map((dialog) => dialog.querySelector("h2")!.textContent)).toEqual(["Why"]);
    back("Why");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stays inside a side sheet, and its Escape is not the sheet's", () => {
    const onClose = vi.fn();
    render(<Sheet open onClose={onClose} title="Build an index"><Term name="Word search" term="BM25" explanation={EXPLAINED} /></Sheet>);
    press(pill());
    const panel = screen.getByRole("dialog", { name: "Word search (BM25)" });
    expect(screen.getByRole("dialog", { name: "Build an index" })).toContainElement(panel);
    // A dialog closes on the same key unless the event was used up.
    expect(fireEvent.keyDown(document.activeElement!, { key: "Escape" })).toBe(false);
    expect(panel).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
