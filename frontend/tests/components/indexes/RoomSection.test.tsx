import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { goTo, RoomSection } from "@/components/indexes/lab/RoomSection";
import { SettingSlider } from "@/components/indexes/lab/SettingSlider";
import { recipeFor } from "@/lib/lab/recipes";
import { SETTINGS } from "@/lib/learn/indexes";

afterEach(() => { vi.restoreAllMocks(); });

describe("a section of the room", () => {
  it("has a name, and an id that links lead to", () => {
    render(<RoomSection id="try" title="Try a question" description="See what an index finds."><p>Inside</p></RoomSection>);
    const section = screen.getByRole("region", { name: "Try a question" });
    expect(section).toHaveAttribute("id", "try");
    expect(section).toHaveTextContent("Try a questionSee what an index finds.Inside");
    section.focus(); // as the browser does when a link leads here
    expect(section).toHaveFocus();
  });
});

describe("going to a section", () => {
  function at(top: number, bottom: number) {
    render(<RoomSection id="vectors" title="The map" />);
    const section = screen.getByRole("region", { name: "The map" });
    section.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
    section.scrollIntoView = vi.fn();
    return section;
  }

  it.each([["above the window", -900, -100], ["below it", 800, 1500], ["at its lower edge", 700, 1500], ["almost gone at the top", -700, 60]])("brings one that is %s onto the screen, and the keyboard with it", (_, top, bottom) => {
    const section = at(top, bottom);
    expect(goTo("vectors")).toBe(true);
    expect(section.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(section).toHaveFocus();
  });

  it.each([["fills the window", -56, 744], ["fills half of it", 92, 480]])("leaves one alone that %s", (_, top, bottom) => {
    const section = at(top, bottom);
    expect(goTo("vectors")).toBe(false);
    expect(section.scrollIntoView).not.toHaveBeenCalled();
    expect(section).not.toHaveFocus();
  });

  it("jumps for someone who asked for less motion", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    const section = at(-900, -100);
    goTo("vectors");
    expect(section.scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "start" });
  });

  it("does nothing if the section is not there", () => {
    expect(goTo("benchmark")).toBe(false);
  });
});

describe("a setting", () => {
  const nprobe = recipeFor("ivf").params.find((spec) => spec.key === "nprobe")!;
  const change = vi.fn();
  const show = (settings: Record<string, number>, suggested = 6) =>
    render(<SettingSlider kind="ivf" spec={nprobe} settings={settings} suggested={suggested} count={1000} dim={384} onChange={change} />);

  it("goes as far as the index allows, and gives its value, not its place on the track", () => {
    show({ nlist: 32, nprobe: 6 });
    const slider = screen.getByRole("slider", { name: "Cells searched" });
    fireEvent.keyDown(slider, { key: "End" });
    expect(change).toHaveBeenLastCalledWith(32);
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(change).toHaveBeenLastCalledWith(7);
    fireEvent.keyDown(slider, { key: "Home" });
    expect(change).toHaveBeenLastCalledWith(1);
  });

  it("says what it is and what raising it trades, also to a screen reader, and more on request", () => {
    show({ nlist: 32, nprobe: 6 });
    expect(screen.getByRole("slider", { name: "Cells searched" })).toHaveAccessibleDescription(/^How many cells a search looks into, the nearest first\.\s*Raising it: better accuracy; worse speed\.$/);
    fireEvent.click(screen.getByRole("button", { name: "nprobe: what it means" }));
    for (const effect of Object.values(SETTINGS.nprobe.raising)) expect(screen.getByRole("dialog")).toHaveTextContent(effect.text);
  });

  it("leads back to what is suggested, if that is possible", () => {
    const { unmount } = show({ nlist: 32, nprobe: 12 });
    fireEvent.click(screen.getByRole("button", { name: "Suggested: 6" }));
    expect(change).toHaveBeenLastCalledWith(6);
    unmount();
    show({ nlist: 4, nprobe: 2 });
    expect(screen.queryByRole("button", { name: /^Suggested/ })).toBeNull();
  });

  it("says what is wrong with its value, still shows where that lies, and is one step from one that fits", () => {
    show({ nlist: 4, nprobe: 9 });
    expect(screen.getByRole("alert")).toHaveTextContent("Cells searched cannot be more than the number of cells, 4.");
    const slider = screen.getByRole("slider", { name: "Cells searched" });
    expect(slider).toHaveAttribute("aria-valuetext", "9");
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(change).toHaveBeenLastCalledWith(4);
  });
});
