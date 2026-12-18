import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProgressBar } from "@/components/ui/ProgressBar";

describe("ProgressBar", () => {
  it("is named by its label and shows how far it has gone", () => {
    render(<ProgressBar value={42.4} label="Installing" />);
    const bar = screen.getByRole("progressbar", { name: "Installing" });
    expect(bar).toHaveAttribute("aria-valuenow", "42");
    expect(screen.getByText("42%")).toHaveClass("shrink-0");
    // A long label wraps beside the number instead of pushing it out of sight.
    expect(screen.getByText("Installing")).toHaveClass("min-w-0", "break-words");
  });

  it("shows work of unknown length as activity without a number, still named for screen readers", () => {
    const { container } = render(<ProgressBar value={null} label="Reading the file" />);
    const bar = screen.getByRole("progressbar", { name: "Reading the file" });
    expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText(/%$/)).toBeNull();
    // Pulses like a loading placeholder, and holds still for people who turn motion off.
    const fill = container.querySelector("[role=progressbar] > div")!;
    expect(fill.className).toMatch(/motion-safe:animate-/);
    expect(fill.className).toMatch(/motion-reduce:/);
  });

  it("takes a label with markup, named in plain words", () => {
    render(<ProgressBar value={50} label={<span>Sending <b>notes.txt</b>, part 2 of 2</span>} name="Sending notes.txt, part 2 of 2" />);
    expect(screen.getByRole("progressbar", { name: "Sending notes.txt, part 2 of 2" })).toBeInTheDocument();
    expect(screen.getByText("notes.txt")).toBeInTheDocument();
  });
});
