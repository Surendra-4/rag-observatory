import { afterEach, describe, expect, it } from "vitest";
import { fireEvent } from "@testing-library/react";
import { quietIfPressed } from "@/components/ui/quietFocus";

const handed = <K extends "button" | "input">(name: K) => {
  const el = document.createElement(name);
  document.body.append(el);
  el.focus();
  return el;
};

afterEach(() => { document.body.innerHTML = ""; });

describe("the focus that a press hands on", () => {
  it("stands without a ring until it moves on, as Chrome has it and WebKit does not", () => {
    fireEvent.pointerDown(document.body);
    const button = handed("button");
    quietIfPressed();
    expect(button).toHaveAttribute("data-handed");
    button.blur();
    expect(button).not.toHaveAttribute("data-handed");
  });

  it("has its ring again as soon as a key is pressed on it, as after a mouse one goes on by keyboard", () => {
    fireEvent.pointerDown(document.body);
    const button = handed("button");
    quietIfPressed();
    fireEvent.keyDown(button, { key: "Enter" });
    expect(button).not.toHaveAttribute("data-handed");
  });

  it("is marked wherever the page hands it after a press, with nothing more to call", () => {
    fireEvent.pointerDown(document.body);
    const passage = handed("button");
    expect(passage).toHaveAttribute("data-handed");
  });

  it("keeps its ring where a key did the pressing, and in a field", () => {
    fireEvent.keyDown(document.body, { key: "Enter" });
    const button = handed("button");
    quietIfPressed();
    expect(button).not.toHaveAttribute("data-handed");
    fireEvent.pointerDown(document.body);
    const field = handed("input");
    quietIfPressed();
    expect(field).not.toHaveAttribute("data-handed");
  });
});
