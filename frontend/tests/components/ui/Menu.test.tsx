import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Menu, MenuItem } from "@/components/ui/Menu";

const trigger = () => screen.getByRole("button", { name: "Contents" });
const item = (name: string) => screen.getByRole("menuitem", { name });
const key = (name: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key: name, ...more });

function Contents() {
  return (
    <Menu label="Contents" trigger={<button>Contents</button>}>
      <MenuItem href="#searches" current>Searches</MenuItem>
      <MenuItem href="#files">Files</MenuItem>
      <MenuItem href="#settings">Settings</MenuItem>
      <MenuItem href="#sources">Sources</MenuItem>
    </Menu>
  );
}

describe("Menu", () => {
  it("opens on a press with the focus on its first entry", () => {
    render(<Contents />);
    expect(trigger()).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    expect(trigger()).toHaveAttribute("aria-controls", screen.getByRole("menu", { name: "Contents" }).id);
    expect(item("Searches")).toHaveFocus();
  });

  it("holds links, and says which of them leads to where the reader is", () => {
    render(<Contents />);
    fireEvent.click(trigger());
    expect(screen.getAllByRole("menuitem").map((entry) => entry.getAttribute("href"))).toEqual(["#searches", "#files", "#settings", "#sources"]);
    expect(screen.getAllByRole("menuitem", { current: "page" })).toEqual([item("Searches")]);
  });

  it("opens from the arrow keys: down on the first entry, up on the last", () => {
    render(<Contents />);
    trigger().focus();
    key("ArrowDown");
    expect(item("Searches")).toHaveFocus();
    key("Escape");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger()).toHaveFocus();
    key("ArrowUp");
    expect(item("Sources")).toHaveFocus();
  });

  it("moves with the arrows and round the ends, and to the ends with Home and End", () => {
    render(<Contents />);
    fireEvent.click(trigger());
    key("ArrowDown");
    expect(item("Files")).toHaveFocus();
    key("ArrowUp");
    key("ArrowUp");
    expect(item("Sources")).toHaveFocus();
    key("ArrowDown");
    expect(item("Searches")).toHaveFocus();
    key("End");
    expect(item("Sources")).toHaveFocus();
    key("Home");
    expect(item("Searches")).toHaveFocus();
  });

  it("jumps to what is typed", () => {
    render(<Contents />);
    fireEvent.click(trigger());
    key("s");
    expect(item("Settings")).toHaveFocus();
    key("o"); // "so", from where it is now
    expect(item("Sources")).toHaveFocus();
  });

  it("goes where was chosen, closes and gives the focus back", () => {
    render(<Contents />);
    fireEvent.click(trigger());
    key("End");
    const followed = vi.fn((e: Event) => e.preventDefault()); // there is no page to go to here
    item("Sources").addEventListener("click", followed);
    expect(key(" ")).toBe(false); // or the page would scroll as well
    expect(followed).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger()).toHaveFocus();
  });

  it("closes on Tab and on a press elsewhere", () => {
    render(<><p>Elsewhere</p><Contents /></>);
    fireEvent.click(trigger());
    key("Tab");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger()).toHaveFocus();
    fireEvent.click(trigger());
    fireEvent.pointerDown(screen.getByText("Elsewhere"));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
