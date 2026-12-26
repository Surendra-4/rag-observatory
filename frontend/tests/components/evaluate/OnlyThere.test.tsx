import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requests, serve } from "./open";

const nav = vi.hoisted(() => ({ notFound: vi.fn(() => { throw new Error("there is no page here"); }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/evaluate", useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), useSearchParams: () => new URLSearchParams(""), notFound: nav.notFound }));

import Page, { metadata } from "@/app/evaluate/page";
import { noteWhatTheServerSays } from "@/lib/serverSays";

afterEach(() => {
  cleanup(); // before it changes under a page that is still there
  act(() => noteWhatTheServerSays({}));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the address /evaluate", () => {
  it("is no page on a server without pipelines, and asks it for nothing of this room", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const server = serve();
    act(() => noteWhatTheServerSays({ pipelines: false }));
    expect(() => render(<Page />)).toThrow("there is no page here");
    expect(requests(server)).toEqual([]);
  });

  it("is the room where the server says that it has them", async () => {
    serve();
    act(() => noteWhatTheServerSays({ pipelines: true }));
    await act(async () => { render(<Page />); });
    expect(screen.getByRole("heading", { level: 1, name: "Evaluate" })).toBeInTheDocument();
  });

  it("is kept out of search engines, as every room is", () => {
    expect(metadata.robots).toMatchObject({ index: false });
  });
});
