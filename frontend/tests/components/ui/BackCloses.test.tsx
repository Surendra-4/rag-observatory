import * as React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Popover } from "@/components/ui/Popover";
import { Sheet } from "@/components/ui/Sheet";
import { Drawer } from "@/components/ask/Drawer";
import { setWindow } from "../../setup/window";

/** A browser's history of one tab, with what a router leaves in the state of its entries. */
class Tab {
  entries: Array<{ page: string; state: object }> = [{ page: "/files", state: { router: 1 } }, { page: "/ask", state: { router: 2 } }];
  at = 1;
  get state() { return this.entries[this.at].state; }
  get page() { return this.entries[this.at].page; }
  pushState = (state: object) => { this.entries = [...this.entries.slice(0, ++this.at), { page: this.entries[this.at - 1].page, state }]; };
  replaceState = (state: object) => { this.entries[this.at] = { page: this.page, state }; };
  /** A link pressed: the router's entry, which has nothing of ours. */
  follow(page: string) { this.pushState({ router: 3 }); this.entries[this.at].page = page; }
  back = () => { this.go(-1); };
  go(by: number) {
    if (!this.entries[this.at + by]) return;
    this.at += by;
    window.dispatchEvent(new PopStateEvent("popstate", { state: this.state }));
  }
}

let tab: Tab;
beforeEach(() => {
  tab = new Tab();
  vi.spyOn(window, "history", "get").mockReturnValue(tab as unknown as History);
  tab.go(0); // the file behind this looks at where it is
});
afterEach(() => vi.restoreAllMocks());

const back = () => act(async () => tab.go(-1));
const forward = () => act(async () => tab.go(1));
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const opened = (name: string) => screen.queryByRole("dialog", { name })?.hasAttribute("open") ?? false;

function Page({ children }: { children?: React.ReactNode }) {
  const [open, setOpen] = React.useState<"drawer" | "sheet" | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      <button onClick={() => setOpen("drawer")}>Open the drawer</button>
      <button onClick={() => setOpen("sheet")}>Open the sheet</button>
      <Drawer open={open === "drawer"} onClose={close} from="start" label="Drawer" className=""><button onClick={close}>Done</button></Drawer>
      <Sheet open={open === "sheet"} onClose={close} title="Sheet">{children}</Sheet>
    </>
  );
}

describe("the browser's Back", () => {
  it.each([["drawer", "Drawer"], ["sheet", "Sheet"]])("closes an open %s and stays on the page, and only then leaves it", async (what, name) => {
    render(<Page />);
    await press(`Open the ${what}`);
    expect(opened(name)).toBe(true);
    await back();
    expect(opened(name)).toBe(false);
    expect(tab.page).toBe("/ask");
    await back();
    expect(tab.page).toBe("/files");
  });

  it("leaves with one press when the drawer was closed in another way, however often it was opened", async () => {
    render(<Page />);
    for (let i = 0; i < 3; i++) {
      await press("Open the drawer");
      await press("Done");
    }
    expect(tab.page).toBe("/ask");
    await back();
    expect(tab.page).toBe("/files");
  });

  it("closes it again when it is opened again after that", async () => {
    render(<Page />);
    await press("Open the drawer");
    await back();
    await press("Open the drawer");
    await press("Done");
    await press("Open the sheet");
    await back();
    expect(opened("Sheet")).toBe(false);
    expect(tab.page).toBe("/ask");
    await back();
    expect(tab.page).toBe("/files");
  });

  it("closes what was opened last first", async () => {
    setWindow(390);
    render(<Page><Popover title="Recall" trigger={<button>What is recall?</button>}>The share it finds.</Popover></Page>);
    await press("Open the sheet");
    await press("What is recall?");
    expect(opened("Recall")).toBe(true);
    await back();
    expect(opened("Recall")).toBe(false);
    expect(opened("Sheet")).toBe(true);
    await back();
    expect(opened("Sheet")).toBe(false);
    expect(tab.page).toBe("/ask");
    setWindow(1024);
  });

  it("does not undo a step to another page made from inside it, and leads back to the page it was open on", async () => {
    const { unmount } = render(<Page />);
    await press("Open the drawer");
    tab.follow("/indexes");
    unmount();
    expect(tab.page).toBe("/indexes");
    await back();
    expect(tab.page).toBe("/ask");
    render(<Page />);
    expect(opened("Drawer")).toBe(false);
    await back();
    expect(tab.page).toBe("/files");
  });

  it("opens nothing on the way forward", async () => {
    render(<Page />);
    await press("Open the drawer");
    await back();
    await forward();
    expect(opened("Drawer")).toBe(false);
    expect(tab.page).toBe("/ask");
  });

  it("leaves what the router keeps in the entries as it was", async () => {
    render(<Page />);
    await press("Open the drawer");
    expect(tab.entries.slice(1).map(({ state }) => state)).toEqual([{ router: 2, over: 0 }, { router: 2, over: 1 }]);
  });
});
