import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Popover } from "@/components/ui/Popover";
import { Sheet } from "@/components/ui/Sheet";
import { ToastProvider, useSay, useToast } from "@/components/ui/Toast";

function Say({ text = "Index built" }: { text?: string }) {
  const toast = useToast();
  return <button onClick={() => toast(text)}>Say {text}</button>;
}
const say = (text = "Index built") => fireEvent.click(screen.getByRole("button", { name: `Say ${text}` }));
const message = (text = "Index built") => screen.getByText(text, { selector: "span" });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Toast", () => {
  it("goes away on its own, but not while it is being read", () => {
    vi.useFakeTimers();
    render(<ToastProvider><Say /></ToastProvider>);
    say();
    const shown = message();
    fireEvent.pointerEnter(shown.parentElement!);
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(shown).toBeInTheDocument();
    fireEvent.pointerLeave(shown.parentElement!);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(shown).not.toBeInTheDocument();
  });
});

describe("a message while a side sheet is open", () => {
  // The sheet is a modal dialog: what lies outside it is under it, dimmed, and answers to nobody.
  const Room = ({ open }: { open: boolean }) => (
    <ToastProvider>
      <Say text="Before" />
      <Sheet open={open} onClose={() => {}} title="Build an index" footer={<button>Build</button>}><Say text="Name is taken" /></Sheet>
    </ToastProvider>
  );
  const sheet = () => screen.getByRole("dialog", { name: "Build an index" });

  it("is shown in the sheet, where it can be read and dismissed", () => {
    render(<Room open />);
    say("Name is taken");
    expect(sheet()).toContainElement(message("Name is taken"));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Name is taken", { selector: "span" })).toBeNull();
  });

  it("is announced: what announces it is there before the message comes", () => {
    render(<Room open />);
    const region = sheet().querySelector("[role=status]");
    expect(region).toBeEmptyDOMElement();
    say("Name is taken");
    expect(region).toContainElement(message("Name is taken"));
  });

  it("goes on on the page when the sheet closes before it was read", () => {
    const { rerender } = render(<Room open />);
    say("Name is taken");
    rerender(<Room open={false} />);
    expect(message("Name is taken")).toBeInTheDocument();
    expect(document.querySelector("dialog")).not.toContainElement(message("Name is taken"));
    say("Before");
    expect(document.querySelector("dialog")).not.toContainElement(message("Before"));
  });

  it("leaves one that was there before where it is", () => {
    const { rerender } = render(<Room open={false} />);
    say("Before");
    rerender(<Room open />);
    expect(sheet()).not.toContainElement(message("Before"));
  });

  it("is shown in what comes up from below on a phone too", () => {
    vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
      matches: media.includes("max-width: 39.9375rem"), media, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
    }));
    render(<ToastProvider><Popover title="Delete?" trigger={<button>Delete</button>}><Say text="It could not be deleted" /></Popover></ToastProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    say("It could not be deleted");
    expect(screen.getByRole("dialog", { name: "Delete?" })).toContainElement(message("It could not be deleted"));
  });
});

describe("where a message goes", () => {
  /**
   * A window 1000 pixels wide. The message is 300 by 50, at the bottom: in the middle from 350, at the start from 0, at the
   * end from 700. Each button of the page is 100 by 40, where its style says.
   */
  function inAWindow() {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const list = this.parentElement?.closest<HTMLElement>("[data-place]");
      if (this.parentElement === list && list) return new DOMRect({ center: 350, start: 0, end: 700 }[list.dataset.place ?? "center"], 800, 300, 50);
      const { left, top } = (this as HTMLElement).style;
      return left ? new DOMRect(parseFloat(left), parseFloat(top), 100, 40) : new DOMRect(0, 0, 0, 0);
    });
  }
  const At = ({ left, top = 805, disabled }: { left: number; top?: number; disabled?: boolean }) => <button style={{ left: `${left}px`, top: `${top}px` }} disabled={disabled}>At {left}</button>;
  const place = () => message().closest<HTMLElement>("[data-place]")?.dataset.place;

  it("is the middle, unless something to press lies there", () => {
    inAWindow();
    render(<ToastProvider><Say /><At left={400} top={600} /><At left={10} /></ToastProvider>);
    say();
    expect(place()).toBe("center");
  });

  it("is the side where nothing to press lies under it", () => {
    inAWindow();
    const { unmount } = render(<ToastProvider><Say /><At left={400} /></ToastProvider>);
    say();
    expect(place()).toBe("start");
    unmount();
    render(<ToastProvider><Say /><At left={400} /><At left={10} /></ToastProvider>);
    say();
    expect(place()).toBe("end");
  });

  it("is where it covers the least, if something lies everywhere", () => {
    inAWindow();
    render(<ToastProvider><Say /><At left={400} /><At left={520} /><At left={10} /><At left={720} /><At left={840} /></ToastProvider>);
    say();
    expect(place()).toBe("start");
  });

  it("does not mind what cannot be pressed anyway", () => {
    inAWindow();
    render(<ToastProvider><Say /><At left={400} disabled /></ToastProvider>);
    say();
    expect(place()).toBe("center");
  });
});

describe("words for a screen reader alone", () => {
  function Both() {
    const toast = useToast();
    const say = useSay();
    return (
      <>
        <button type="button" onClick={() => toast("Saved")}>Save</button>
        <button type="button" onClick={() => say("Press again to confirm.")}>Arm</button>
      </>
    );
  }

  it("are said where messages are, out of sight, and then gone", () => {
    vi.useFakeTimers();
    render(<ToastProvider><Both /></ToastProvider>);
    for (let n = 0; n < 4; n++) fireEvent.click(screen.getByRole("button", { name: "Arm" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const said = screen.getAllByText("Press again to confirm.");
    expect(said).toHaveLength(3); // as many as messages, and they push no message out of sight
    expect(said[0]).toHaveClass("sr-only");
    expect(said[0].closest("[role=status]")).not.toBeNull();
    expect(screen.getByText("Saved")).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByText("Press again to confirm.")).toBeNull();
  });
});
