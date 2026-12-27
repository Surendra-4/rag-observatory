import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Going } from "@/components/layout/Going";
import { onRouterTransitionStart } from "@/instrumentation-client";
import { arrived } from "@/lib/going";

const at = vi.hoisted(() => ({ pathname: "/files" }));
vi.mock("next/navigation", () => ({ usePathname: () => at.pathname }));

beforeEach(() => { at.pathname = "/files"; window.history.replaceState(null, "", "/files"); });
afterEach(() => act(arrived));

const line = () => document.querySelector(".going");

it("shows that the next page is on its way, until it is there", () => {
  const { rerender } = render(<Going />);
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  act(() => onRouterTransitionStart("/indexes?tab=2"));
  expect(screen.getByRole("status")).toHaveTextContent("Opening the page");
  expect(line()).not.toBeNull();
  at.pathname = "/indexes";
  rerender(<Going />);
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

it("is nothing for another place on the same page, nor for whoever turns back", () => {
  render(<Going />);
  act(() => onRouterTransitionStart("http://localhost:3000/files?type=PDF#top".replace("http://localhost:3000", window.location.origin)));
  expect(line()).toBeNull();
  act(() => onRouterTransitionStart("/indexes"));
  expect(line()).not.toBeNull();
  act(() => onRouterTransitionStart("/files"));
  expect(line()).toBeNull();
});
