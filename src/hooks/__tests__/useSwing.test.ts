import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSwing } from "../useSwing";

describe("useSwing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  /** How far the pet leans one frame after a hand that moved this far let go. */
  const leanAfter = (moved: number) => {
    const { result, unmount } = renderHook(() => useSwing(true));
    const pet = document.createElement("div");
    result.current.ref(pet);
    result.current.grab(0, 0);
    act(() => void vi.advanceTimersByTime(32));
    // Between two frames.
    vi.advanceTimersByTime(8);
    result.current.carry(moved, 0);
    result.current.release();
    act(() => void vi.advanceTimersByTime(32));
    const lean = parseFloat(pet.style.getPropertyValue("--swing-angle"));
    unmount();
    return Math.abs(lean);
  };

  it("feels a flick that is over before the next frame", () => {
    expect(leanAfter(0)).toBeCloseTo(0);
    expect(leanAfter(60)).toBeGreaterThan(0.02);
  });
});
