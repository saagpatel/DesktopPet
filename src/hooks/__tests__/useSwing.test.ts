import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSwing } from "../useSwing";

describe("useSwing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  /** What the pet shows one frame after it was let go. */
  const shownAfter = (
    name: string,
    carry: (to: (y: number) => void) => void,
  ) => {
    const { result, unmount } = renderHook(() => useSwing(true));
    const pet = document.createElement("div");
    result.current.ref(pet);
    result.current.grab(0, 0);
    act(() => void vi.advanceTimersByTime(32));
    carry((to) =>
      result.current.carry(
        name === "--swing-angle" ? to : 0,
        name === "--swing-angle" ? 0 : to,
      ),
    );
    result.current.release();
    act(() => void vi.advanceTimersByTime(32));
    const value = parseFloat(pet.style.getPropertyValue(name));
    unmount();
    return value;
  };
  const frame = () => act(() => void vi.advanceTimersByTime(16));

  it("feels a flick that is told together with the release", () => {
    const lean = (moved: number) =>
      Math.abs(shownAfter("--swing-angle", (to) => to(moved)));
    expect(lean(0)).toBeCloseTo(0);
    expect(lean(60)).toBeGreaterThan(0.02);
  });

  it("lands harder when it is thrown down, also when the last movement has had its frame", () => {
    const tall = (step: number) =>
      shownAfter("--swing-tall", (to) => {
        for (let i = 1; i <= 4; i++) {
          to(step * i);
          frame();
        }
      });
    // About 0.10 with the speed of the throw, and 0.04 without it.
    expect(tall(0.01) - tall(40)).toBeGreaterThan(0.07);
  });
});
