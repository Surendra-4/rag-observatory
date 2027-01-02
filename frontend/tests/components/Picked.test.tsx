import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Picked } from "@/components/ask/Picked";

describe("a choice in a line of small text", () => {
  it("writes what is chosen in the line's letters, and lays the browser's list over it in letters iOS does not zoom into", () => {
    const onChange = vi.fn();
    const { container } = render(
      <label>
        Passages to read
        <Picked shown="3" value="3" onChange={onChange}><option value="3">3</option><option value="5">5</option></Picked>
      </label>,
    );
    const list = screen.getByRole("combobox", { name: "Passages to read" }); // what is written is no part of the name
    expect(list).toHaveClass("text-base", "opacity-0", "absolute", "inset-0");
    expect(container.querySelector("[data-shown]")).toHaveAttribute("data-shown", "3");
    expect(container.querySelector("[data-shown]")).toHaveAttribute("aria-hidden", "true");
    fireEvent.change(list, { target: { value: "5" } });
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
