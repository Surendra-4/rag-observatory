import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Checkbox } from "@/components/ui/Checkbox";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Slider } from "@/components/ui/Slider";
import { TabPanel, Tabs } from "@/components/ui/Tabs";

const key = (name: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key: name, ...more });

function Views({ disabled, rtl }: { disabled?: boolean; rtl?: boolean }) {
  const [view, setView] = React.useState("cards");
  return (
    <div style={{ direction: rtl ? "rtl" : "ltr" }}>
      <SegmentedControl label="View" value={view} onChange={setView} disabled={disabled} options={[{ value: "cards", label: "Cards" }, { value: "compare", label: "Compare", disabled: true }, { value: "details", label: "Details" }, { value: "map", label: "Map", icon: <svg /> }]} />
    </div>
  );
}
const segment = (name: string) => screen.getByRole("radio", { name });

describe("SegmentedControl", () => {
  it("is one named choice and one stop for the Tab key", () => {
    render(<Views />);
    expect(screen.getByRole("radiogroup", { name: "View" })).toBeInTheDocument();
    expect(screen.getAllByRole("radio").filter((r) => r.tabIndex === 0)).toEqual([segment("Cards")]);
    fireEvent.click(segment("Map"));
    expect(segment("Map")).toHaveAttribute("aria-checked", "true");
    expect(segment("Cards")).toHaveAttribute("aria-checked", "false");
    expect(screen.getAllByRole("radio").filter((r) => r.tabIndex === 0)).toEqual([segment("Map")]);
  });

  it("chooses with the arrow keys, passing over what is turned off and going round the ends", () => {
    render(<Views />);
    segment("Cards").focus();
    key("ArrowRight");
    expect(segment("Details")).toHaveFocus();
    expect(segment("Details")).toHaveAttribute("aria-checked", "true");
    key("ArrowDown");
    key("ArrowRight");
    expect(segment("Cards")).toHaveFocus();
    key("End");
    expect(segment("Map")).toHaveAttribute("aria-checked", "true");
    key("Home");
    expect(segment("Cards")).toHaveAttribute("aria-checked", "true");
    key("ArrowRight", { altKey: true });
    expect(segment("Cards")).toHaveAttribute("aria-checked", "true");
  });

  it("follows the direction of the text", () => {
    render(<Views rtl />);
    segment("Cards").focus();
    key("ArrowLeft");
    expect(segment("Details")).toHaveAttribute("aria-checked", "true");
  });

  it("has the usual term for a choice in its name, whether or not there is room to show it", () => {
    render(<SegmentedControl label="On the map" value="index" onChange={() => {}} options={[{ value: "files", label: "Files" }, { value: "index", label: "Clusters", term: "IVF" }]} />);
    expect(segment("Clusters (IVF)")).toHaveTextContent("Clusters (IVF)");
    // On a second line, which is cut off: so it goes away whole, and it takes no room from the other choices.
    expect(screen.getByText("(IVF)").parentElement).toHaveClass("flex-wrap", "overflow-hidden", "h-5");
    expect(segment("Files")).toHaveClass("shrink-0");
    expect(segment("Clusters (IVF)")).not.toHaveClass("shrink-0");
  });

  it("cuts a long name short before it takes room from the other choices", () => {
    render(<SegmentedControl label="On the map" value="index" onChange={() => {}} options={[{ value: "files", label: "Files" }, { value: "index", label: "Your own: graph + compressed", long: true }]} />);
    expect(segment("Files")).toHaveClass("shrink-0");
    expect(segment("Your own: graph + compressed")).not.toHaveClass("shrink-0");
    expect(screen.getByText("Your own: graph + compressed")).toHaveClass("truncate");
  });

  it("does nothing while it is turned off", () => {
    render(<Views disabled />);
    fireEvent.click(segment("Details"));
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(segment("Cards")).toHaveAttribute("aria-checked", "true");
  });
});

function Cells({ start = 50, step = 5, max = 100, rtl }: { start?: number; step?: number; max?: number; rtl?: boolean }) {
  const [value, setValue] = React.useState(start);
  return (
    <div style={{ direction: rtl ? "rtl" : "ltr" }}>
      <Slider label="Cells" description="More cells, shorter searches." value={value} min={0} max={max} step={step} suggested={20} onChange={setValue} format={(n) => `${n} cells`} />
    </div>
  );
}
const slider = () => screen.getByRole("slider", { name: "Cells" });

describe("Slider", () => {
  it("says its value in words and what moving it does", () => {
    render(<Cells />);
    expect(slider()).toHaveAttribute("aria-valuetext", "50 cells");
    expect(slider()).toHaveAccessibleDescription("More cells, shorter searches.");
    fireEvent.change(slider(), { target: { value: "75" } });
    expect(slider()).toHaveAttribute("aria-valuetext", "75 cells");
    expect(screen.getByText("75 cells")).toBeInTheDocument();
  });

  it("moves with the keyboard, one step or ten, and to its ends", () => {
    render(<Cells />);
    slider().focus();
    key("ArrowRight");
    key("ArrowUp");
    expect(slider()).toHaveValue("60");
    key("ArrowLeft");
    key("ArrowDown");
    key("ArrowDown");
    expect(slider()).toHaveValue("45");
    key("PageUp");
    expect(slider()).toHaveValue("95");
    key("PageUp");
    expect(slider()).toHaveValue("100");
    key("PageDown");
    expect(slider()).toHaveValue("50");
    key("Home");
    expect(slider()).toHaveValue("0");
    key("ArrowLeft");
    expect(slider()).toHaveValue("0");
    key("End");
    expect(slider()).toHaveValue("100");
  });

  it("follows the direction of the text from side to side, not up and down", () => {
    render(<Cells rtl />);
    slider().focus();
    key("ArrowLeft");
    expect(slider()).toHaveValue("55");
    key("ArrowUp");
    expect(slider()).toHaveValue("60");
  });

  it("counts small steps without crumbs", () => {
    render(<Cells start={0.1} step={0.1} max={1} />);
    slider().focus();
    key("ArrowRight");
    key("ArrowRight");
    expect(slider()).toHaveAttribute("aria-valuetext", "0.3 cells");
  });

  it("has the suggested value right under the track and before what it does, wherever it is", () => {
    render(<Cells />);
    const [suggested, description] = [screen.getByRole("button", { name: "Suggested: 20 cells" }), screen.getByText("More cells, shorter searches.")];
    expect(slider().parentElement!.nextElementSibling).toBe(suggested);
    expect(suggested.nextElementSibling).toContainElement(description);
    expect(suggested).toHaveTextContent(/^Suggested: 20 cells$/);
    expect(suggested.children).toHaveLength(0); // the mark is on the track, and not here too
  });

  it("goes to the suggested value from its button, and carries on from the slider", () => {
    render(<Cells />);
    fireEvent.click(screen.getByRole("button", { name: "Suggested: 20 cells" }));
    expect(slider()).toHaveValue("20");
    expect(slider()).toHaveFocus();
    expect(screen.getByRole("button", { name: "Suggested: 20 cells" })).toBeDisabled();
  });
});

describe("Checkbox", () => {
  it("answers to a press anywhere on its label, and has its description read out apart from its name", () => {
    const onChange = vi.fn();
    render(<Checkbox label="Keep my files private" description="Only you can search them." checked={false} onChange={onChange} />);
    const box = screen.getByRole("checkbox", { name: "Keep my files private" });
    expect(box).toHaveAccessibleDescription("Only you can search them.");
    fireEvent.click(screen.getByText("Only you can search them."));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

function Searches({ rtl, upright }: { rtl?: boolean; upright?: boolean }) {
  const [active, setActive] = React.useState("words");
  return (
    <div style={{ direction: rtl ? "rtl" : "ltr" }}>
      <Tabs label="Searches" upright={upright} active={active} onChange={setActive} tabs={[{ id: "words", label: "Words" }, { id: "meaning", label: "Meaning" }, { id: "both", label: "Both" }]} />
      {["words", "meaning", "both"].map((id) => <TabPanel key={id} id={id} active={active}>About {id}</TabPanel>)}
    </div>
  );
}

describe("Tabs", () => {
  it("draws a coral line under the selected tab, in the stylesheet too, which the tests otherwise run without", () => {
    render(<Searches />);
    const css = readFileSync(path.resolve(process.cwd(), "src/app/globals.css"), "utf8");
    /** What a rule for tabs with this in it applies to, or whose line under it does. */
    const tabsWith = (style: string) => [...css.matchAll(/^ *([^{}]*\.tab\[[^{}]*) \{([^{}]*)\}/gm)].filter(([, , styles]) => styles.includes(style)).map(([, selector]) => selector.replaceAll("::after", "")).join(", ");
    for (const style of ["bg-accent;", "background: Highlight !important;"]) { // and where the system chooses the colours
      expect(screen.getByRole("tab", { selected: true }).matches(tabsWith(style)), style).toBe(true);
      for (const other of screen.getAllByRole("tab", { selected: false })) expect(other.matches(tabsWith(style)), style).toBe(false);
    }
  });

  it("moves with the arrows, Home and End, and shows the panel of the tab it is on", () => {
    render(<Searches />);
    screen.getByRole("tab", { name: "Words" }).focus();
    key("ArrowRight");
    expect(screen.getByRole("tab", { name: "Meaning" })).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "Meaning" })).toHaveTextContent("About meaning");
    key("End");
    expect(screen.getByRole("tab", { name: "Both" })).toHaveAttribute("aria-selected", "true");
    key("ArrowRight");
    expect(screen.getByRole("tab", { name: "Words" })).toHaveFocus();
    key("End");
    key("Home");
    expect(screen.getByRole("tab", { name: "Words" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Words" })).toHaveAttribute("aria-controls", screen.getByRole("tabpanel").id);
  });

  it("follows the direction of the text", () => {
    render(<Searches rtl />);
    screen.getByRole("tab", { name: "Words" }).focus();
    key("ArrowLeft");
    expect(screen.getByRole("tab", { name: "Meaning" })).toHaveFocus();
  });

  it("stands upright beside its panels where there is room, and says so", () => {
    const wide = (is: boolean) => vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
      matches: is && media === "(min-width: 64rem)", media, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
    }));
    wide(true);
    const { unmount } = render(<Searches upright />);
    expect(screen.getByRole("tablist")).toHaveAttribute("aria-orientation", "vertical");
    expect(screen.getByRole("tablist")).toHaveClass("lg:flex-col");
    screen.getByRole("tab", { name: "Words" }).focus();
    key("ArrowDown");
    expect(screen.getByRole("tab", { name: "Meaning" })).toHaveFocus();
    unmount();

    wide(false); // on a phone they are the same row of words as ever
    const small = render(<Searches upright />);
    expect(screen.getByRole("tablist")).not.toHaveAttribute("aria-orientation");
    small.unmount();
    wide(true);
    render(<Searches />);
    expect(screen.getByRole("tablist")).not.toHaveAttribute("aria-orientation");
    vi.restoreAllMocks();
  });
});
