import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DropZone } from "@/components/ingest/DropZone";

function makeFile(name: string, content = "x"): File {
  return new File([content], name, { type: "text/plain" });
}

describe("DropZone", () => {
  it("renders the drop hint", () => {
    render(<DropZone onFiles={vi.fn()} />);
    expect(screen.getByText(/Drop files here or click to browse/i)).toBeInTheDocument();
  });

  it("speaks of dropping and clicking only where there is a mouse", () => {
    render(<DropZone onFiles={vi.fn()} />);
    // jsdom knows no pointer: these are the rules that decide.
    expect(screen.getByText("Drop files here or click to browse")).toHaveClass("[@media(pointer:coarse)]:hidden");
    expect(screen.getByText("Choose files")).toHaveClass("hidden", "[@media(pointer:coarse)]:block");
  });

  it("calls onFiles with dropped files", () => {
    const onFiles = vi.fn();
    render(<DropZone onFiles={onFiles} />);
    const zone = screen.getByRole("button");
    const file = makeFile("hello.txt");
    fireEvent.drop(zone, {
      dataTransfer: { files: [file] },
    });
    expect(onFiles).toHaveBeenCalledWith([file]);
  });

  it.each([
    ["a mouse, and nothing chosen yet", false, false, "Drop files here or click to browse Add files"],
    ["a mouse, once files are chosen", false, true, "Drop files here or click to browse"],
    ["a finger", true, false, "Choose files"],
  ])("is named by the words in sight, for %s", (_, touch, quiet, name) => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: touch && query === "(pointer: coarse)", addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
    render(<DropZone onFiles={vi.fn()} quiet={quiet} />);
    expect(screen.getByRole("button")).toHaveAccessibleName(name);
    vi.restoreAllMocks();
  });

  it("is keyboard-focusable (a11y)", () => {
    render(<DropZone onFiles={vi.fn()} />);
    const zone = screen.getByRole("button");
    expect(zone).toHaveAttribute("tabindex", "0");
  });
});
