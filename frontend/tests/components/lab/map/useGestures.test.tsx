import { fireEvent, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useGestures } from "@/components/lab/map/useGestures";

const did = { move: vi.fn(), zoom: vi.fn(() => true), tap: vi.fn(), hover: vi.fn(), passedOn: vi.fn() };
/** The map's frame: a border of one pixel, with its corner this far from the window's. */
let element: HTMLElement;
let corner: { left: number; top: number };

beforeEach(() => {
  vi.clearAllMocks();
  corner = { left: 100, top: 50 };
  element = document.createElement("div");
  element.getBoundingClientRect = () => new DOMRect(corner.left, corner.top, 640, 400);
  Object.defineProperties(element, { clientLeft: { value: 1 }, clientTop: { value: 1 } });
  const ref = { current: element };
  renderHook(() => useGestures(ref, did));
});

const mouse = (clientX: number, clientY: number) => ({ clientX, clientY, pointerId: 1, pointerType: "mouse" });
const finger = (pointerId: number, clientX: number, clientY: number) => ({ clientX, clientY, pointerId, pointerType: "touch" });

describe("where a gesture is on the map", () => {
  it("is counted from the inside of its frame, wherever that is in the window now", () => {
    fireEvent.pointerMove(element, mouse(121, 91));
    expect(did.hover).toHaveBeenLastCalledWith({ x: 20, y: 40 }, 12);
    corner = { left: 30, top: -300 }; // the page was scrolled, and is narrower
    fireEvent.pointerMove(element, mouse(121, 91));
    expect(did.hover).toHaveBeenLastCalledWith({ x: 90, y: 390 }, 12);
    fireEvent.pointerDown(element, mouse(121, 91));
    fireEvent.pointerUp(element, mouse(121, 91));
    expect(did.tap).toHaveBeenLastCalledWith({ x: 90, y: 390 }, 12);
  });

  it("is where the wheel turns, so that the map zooms around the pointer", () => {
    fireEvent.pointerDown(element, mouse(121, 91));
    fireEvent.pointerUp(element, mouse(121, 91));
    // The wheel of the test browser does not know where the pointer is.
    fireEvent(element, Object.assign(new WheelEvent("wheel", { deltaY: -100, cancelable: true }), { clientX: 201, clientY: 151 }));
    expect(did.zoom).toHaveBeenLastCalledWith(Math.exp(0.2), { x: 100, y: 100 });
  });

  it("is halfway between two fingers, and they zoom by as much as they part", () => {
    fireEvent.pointerDown(element, finger(1, 201, 151));
    fireEvent.pointerDown(element, finger(2, 301, 151));
    fireEvent.pointerMove(element, finger(2, 401, 151));
    expect(did.zoom).toHaveBeenLastCalledWith(2, { x: 200, y: 100 });
    expect(did.move).toHaveBeenLastCalledWith(50, 0); // the middle of the two went half as far as the one
    fireEvent.pointerUp(element, finger(2, 401, 151));
    fireEvent.pointerUp(element, finger(1, 201, 151));
    expect(did.tap).not.toHaveBeenCalled();
  });
});
