import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Waiting } from "@/components/ui/Section";

// A screen reader tells of what changes in a live region. One that appears with its words in it often says nothing.

afterEach(() => vi.useRealTimers());

describe("what is being waited for", () => {
  it("is there at once, and is written once more in the region a moment later", () => {
    vi.useFakeTimers();
    render(<Waiting label="Loading your files" />);
    const region = screen.getByRole("status");
    const first = screen.getByText("Loading your files");

    act(() => { vi.advanceTimersByTime(200); });

    const again = screen.getByText("Loading your files");
    expect(again).not.toBe(first);
    expect(screen.getByRole("status")).toBe(region);
    expect(region).toContainElement(again);
  });
});
