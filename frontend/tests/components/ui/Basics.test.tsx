import type * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Button, buttonClass } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmButton, PRESS_AGAIN } from "@/components/ui/ConfirmButton";
import { ToastProvider } from "@/components/ui/Toast";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field, Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { PageHeader, Panel } from "@/components/ui/Page";
import { Facts } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { Sheet } from "@/components/ui/Sheet";
import { Slider } from "@/components/ui/Slider";
import { Term, TermPill } from "@/components/ui/Term";
import { Thread, ThreadStep } from "@/components/ui/Thread";

afterEach(() => vi.useRealTimers());

describe("Button", () => {
  const button = () => screen.getByRole("button", { name: "Build index" });

  it("keeps its name while it is busy, and cannot be pressed twice", () => {
    const [onClick, around] = [vi.fn(), vi.fn()];
    render(<div onClick={around}><Button loading onClick={onClick}>Build index</Button></div>);
    expect(button()).toHaveAttribute("aria-busy", "true");
    expect(button()).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button());
    expect(onClick).not.toHaveBeenCalled();
    expect(around).not.toHaveBeenCalled(); // nor does the row it sits in take it for a press on itself
  });

  it("keeps the focus while it is busy, so that the keyboard goes on from there", () => {
    const { rerender } = render(<Button>Build index</Button>);
    button().focus();
    // As a room does that lets one thing run at a time: every button is off, and the one pressed is busy.
    rerender(<Button loading disabled>Build index</Button>);
    expect(button()).toBeEnabled();
    expect(button()).toHaveFocus();
    rerender(<Button disabled>Build index</Button>);
    expect(button()).toBeDisabled();
  });

  it("does not send its form a second time while it is busy", () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const form = (busy: boolean) => <form onSubmit={onSubmit}><Button type="submit" loading={busy}>Build index</Button></form>;
    const { rerender } = render(form(false));
    fireEvent.click(button());
    rerender(form(true));
    fireEvent.click(button());
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe("PageHeader", () => {
  it("takes a name that runs its own way as its title", () => {
    render(<PageHeader title={<bdi dir="auto">دليل الموظف</bdi>} />);
    expect(screen.getByRole("heading", { level: 1, name: "دليل الموظف" }).querySelector("bdi")).toHaveAttribute("dir", "auto");
  });

  it("has one line of up to 80 letters under it, or two of the same length", () => {
    render(<PageHeader title="Files" description="6 files, 26 passages." />);
    expect(screen.getByText("6 files, 26 passages.")).toHaveClass("max-w-[54ch]", "text-balance");
  });
});

describe("running text", () => {
  // A `ch` is a zero, and in this type most letters are narrower: 50 of them are a line of about 70 letters, 65 are one of 90.
  const PARTS: Record<string, (text: string) => React.ReactElement> = {
    "under the title of a panel": (text) => <Panel title="Files" description={text} />,
    "under the title of a thread": (text) => <Thread title="Steps" description={text}><ThreadStep id="read" n={1} name="Read" /></Thread>,
    "about a step": (text) => <Thread title="Steps"><ThreadStep id="read" n={1} name="Read" about={text} defaultOpen /></Thread>,
    "in a note": (text) => <Note>{text}</Note>,
    "in a message about what went wrong": (text) => <ErrorBox error={new Error(text)} />,
    "under a field": (text) => <Field label="Words" htmlFor="words" hint={text}><Input id="words" /></Field>,
    "about what is wrong with a field": (text) => <Field label="Words" htmlFor="words" error={text}><Input id="words" /></Field>,
    "under a slider": (text) => <Slider label="Cells" description={text} value={1} min={1} max={9} onChange={() => {}} />,
    "under a choice to tick": (text) => <Checkbox checked={false} onChange={() => {}} label="Clusters" description={text} />,
  };

  it.each(Object.keys(PARTS))("%s has lines of about 70 letters", (place) => {
    render(PARTS[place]("Sorts the vectors into groups."));
    const text = screen.getByText("Sorts the vectors into groups.");
    expect(text.closest(".max-w-\\[50ch\\]")).toBeInTheDocument();
    expect(text.closest("p, .text-pretty")).toBeInTheDocument(); // and no word alone in the last of them
  });
});

describe("Facts", () => {
  it("can explain a label", () => {
    render(<Facts rows={[["Files", "24"], [<Term key="cells" name="Cells" term="nlist" explanation={{ text: "Groups of vectors." }} />, "64"]]} />);
    expect(screen.getAllByRole("term").map((label) => label.textContent)).toEqual(["Files", "Cellsnlist"]);
    fireEvent.click(screen.getByRole("button", { name: "nlist: what it means" }));
    expect(screen.getByRole("dialog", { name: "Cells (nlist)" })).toHaveTextContent("Groups of vectors.");
  });
});

describe("a value in Facts", () => {
  it("goes under its label, whole, where it does not fit beside it", () => {
    render(<Facts rows={[["Version", "The RAG Observatory 0.2.0-foundation"], ["Model", "all-MiniLM-L6-v2"], ["Signs in with", "Email and password"]]} />);
    const [version, model, words] = screen.getAllByRole("definition");
    expect(version.parentElement).toHaveClass("flex-wrap");
    expect(version).toHaveTextContent("The RAG Observatory 0.2.0-foundation");
    // A line may end at a hyphen, so a word with one is kept together. One that is alone has the line to itself.
    expect([...version.children].map((word) => word.textContent)).toEqual(["0.2.0-foundation"]);
    expect(version.firstElementChild).toHaveClass("inline-block");
    expect(model.children).toHaveLength(0);
    expect(words.children).toHaveLength(0);
  });
});

describe("Field", () => {
  it("ties its hint and what is wrong to the control inside it", () => {
    const { rerender } = render(<Field label="Words" htmlFor="words" hint="Between 50 and 1,000."><Input id="words" /></Field>);
    const input = screen.getByRole("textbox", { name: "Words" });
    expect(input).toHaveAccessibleDescription("Between 50 and 1,000.");
    expect(input).not.toHaveAttribute("aria-invalid");
    rerender(<Field label="Words" htmlFor="words" hint="Between 50 and 1,000." error="Write a number."><Input id="words" /></Field>);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Write a number. Between 50 and 1,000.");
    expect(screen.getByRole("alert")).toHaveTextContent("Write a number.");
  });

  it("has room beside its label for the usual term, which is no part of the control's name", () => {
    render(<Field label="Cells" term={<TermPill name="Cells" term="nlist" explanation={{ text: "Groups of vectors." }} />} aside={<a href="/reset">Start again</a>} htmlFor="cells"><Input id="cells" /></Field>);
    expect(screen.getByRole("textbox", { name: "Cells" })).toBeInTheDocument();
    const pill = screen.getByRole("button", { name: "nlist: what it means" });
    expect(screen.getByText("Cells").parentElement).toContainElement(pill); // right beside it, not at the far end
    expect(screen.getByText("Cells").parentElement).not.toContainElement(screen.getByRole("link", { name: "Start again" }));
  });

  it("does the same for a list, and leaves other controls inside it alone", () => {
    render(<Field label="Kind" htmlFor="kind" hint="It can be changed."><Select id="kind" options={[{ value: "flat", label: "Flat" }]} /><Input aria-label="Other" /></Field>);
    expect(screen.getByRole("combobox", { name: "Kind" })).toHaveAccessibleDescription("It can be changed.");
    expect(screen.getByRole("textbox", { name: "Other" })).not.toHaveAttribute("aria-describedby");
  });
});

describe("ConfirmButton", () => {
  const ask = () => screen.getByRole("button", { name: "Delete" });
  const sure = () => screen.getByRole("button", { name: "Really delete" });

  it("acts on the second press only", () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton confirm="Really delete" onConfirm={onConfirm}>Delete</ConfirmButton>);
    fireEvent.click(ask());
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(sure());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(ask()).toBeInTheDocument();
  });

  it("looks like any outlined button until it is armed, and is red all over then, with an icon", () => {
    render(<ConfirmButton confirm="Really delete" onConfirm={() => {}}>Delete</ConfirmButton>);
    expect(ask().className).toBe(buttonClass({ variant: "secondary", size: "sm" }));
    expect(ask().className).not.toContain("danger");
    fireEvent.click(ask());
    expect(sure()).toHaveClass("bg-danger", "text-danger-fg");
    expect(screen.getByText("Really delete").querySelector("svg")).toBeInTheDocument();
  });

  it("says what it deletes to a screen reader, before both presses, where a list has many of them", () => {
    render(<ConfirmButton confirm="Really delete" about="“Notes”" onConfirm={() => {}}>Delete</ConfirmButton>);
    const button = screen.getByRole("button", { name: "Delete “Notes”" });
    fireEvent.click(button);
    expect(button).toHaveAccessibleName("Really delete “Notes”");
  });

  it("tells a screen reader after the first press that it takes another", () => {
    render(<ToastProvider><ConfirmButton confirm="Really delete" onConfirm={() => {}}>Delete</ConfirmButton></ToastProvider>);
    fireEvent.click(ask());
    expect(screen.getByText(PRESS_AGAIN).closest("[role=status]")).not.toBeNull();
    fireEvent.click(sure());
    expect(screen.getAllByText(PRESS_AGAIN)).toHaveLength(1); // the second press has nothing of its own to say
  });

  it("does not take a double click for the two presses", () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton confirm="Really delete" onConfirm={onConfirm}>Delete</ConfirmButton>);
    fireEvent.click(ask(), { detail: 1 });
    fireEvent.click(sure(), { detail: 2 });
    fireEvent.click(sure(), { detail: 3 });
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(sure(), { detail: 1 }); // a press of its own
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("keeps the focus while it is deleting, and cannot be pressed again before that ends", () => {
    const onConfirm = vi.fn();
    const button = (deleting: boolean) => <ConfirmButton confirm="Really delete" onConfirm={onConfirm} loading={deleting} disabled={deleting}>Delete</ConfirmButton>;
    const { rerender } = render(button(false));
    ask().focus();
    fireEvent.click(ask());
    fireEvent.click(sure());
    rerender(button(true));
    expect(ask()).toHaveFocus();
    expect(ask()).toBeEnabled();
    expect(ask()).toHaveAttribute("aria-busy", "true");
    fireEvent.click(ask());
    rerender(button(false)); // it failed
    expect(ask()).toHaveFocus();
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("takes the focus when it is armed, which Safari does not give a pressed button: moving away and Escape then reach it", () => {
    render(<ConfirmButton confirm="Really delete" onConfirm={() => {}}>Delete</ConfirmButton>);
    fireEvent.click(ask()); // like Safari, this moves no focus of its own
    expect(sure()).toHaveFocus();
  });

  it("goes back on Escape, on moving away and after a while", () => {
    vi.useFakeTimers();
    render(<ConfirmButton confirm="Really delete" onConfirm={() => {}}>Delete</ConfirmButton>);
    fireEvent.click(ask());
    expect(fireEvent.keyDown(sure(), { key: "Escape" })).toBe(false);
    fireEvent.click(ask());
    fireEvent.blur(sure());
    fireEvent.click(ask());
    act(() => { vi.advanceTimersByTime(8000); });
    expect(ask()).toBeInTheDocument();
  });
});

describe("Sheet", () => {
  it("closes on a press beside it, not on one that began inside", () => {
    const onClose = vi.fn();
    render(<Sheet open onClose={onClose} title="Build an index"><p>Inside</p></Sheet>);
    const sheet = screen.getByRole("dialog", { name: "Build an index" });
    fireEvent.pointerDown(screen.getByText("Inside"));
    fireEvent.click(sheet);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(sheet);
    fireEvent.click(sheet);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("is not closed by a dialog inside it that closes", () => {
    const onClose = vi.fn();
    render(<Sheet open onClose={onClose} title="Build an index"><dialog aria-label="Inner" open>Inside</dialog></Sheet>);
    fireEvent(screen.getByRole("dialog", { name: "Inner" }), new Event("close"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent(screen.getByRole("dialog", { name: "Build an index" }), new Event("close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("names two sheets on one page apart", () => {
    render(<><Sheet open onClose={() => {}} title="First">1</Sheet><Sheet open onClose={() => {}} title="Second">2</Sheet></>);
    expect(screen.getByRole("dialog", { name: "First" })).toHaveTextContent("1");
    expect(screen.getByRole("dialog", { name: "Second" })).toHaveTextContent("2");
  });
});
