import { afterEach, describe, expect, it } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { BarColour } from "@/components/layout/BarColour";
import { BAR } from "@/lib/barColour";

const head = () => {
  for (const [media, content] of [["light", BAR.light], ["dark", BAR.dark]]) {
    const meta = Object.assign(document.createElement("meta"), { name: "theme-color", content });
    meta.setAttribute("media", `(prefers-color-scheme: ${media})`);
    document.head.append(meta);
  }
};
const asked = () => [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map((meta) => meta.content);

afterEach(() => {
  document.documentElement.classList.remove("dark");
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.remove());
});

describe("the colour of a phone's own bar", () => {
  it("is the theme that is on, whatever the phone's is, and stays so when the theme or the head changes", async () => {
    head();
    document.documentElement.classList.add("dark"); // chosen by hand on a light phone
    render(<BarColour />);
    expect(asked()).toEqual([BAR.dark, BAR.dark]);
    // Moving to another page writes the head anew.
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.remove());
    head();
    await waitFor(() => expect(asked()).toEqual([BAR.dark, BAR.dark]));
    document.documentElement.classList.remove("dark");
    await waitFor(() => expect(asked()).toEqual([BAR.light, BAR.light]));
  });
});
