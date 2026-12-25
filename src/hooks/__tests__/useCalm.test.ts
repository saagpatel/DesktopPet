import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invokeMaybe } from "../../lib/tauri";
import { useCalm } from "../useCalm";

vi.mock("../../lib/tauri", () => ({ invokeMaybe: vi.fn() }));

describe("useCalm", () => {
  let reduced = false;
  let tell: () => void = () => {};

  beforeEach(() => {
    vi.useFakeTimers();
    reduced = false;
    vi.mocked(invokeMaybe).mockReset().mockResolvedValue(false);
    vi.stubGlobal("matchMedia", (text: string) => ({
      // A browser answers "no" to a question it does not know.
      get matches() {
        return reduced && text === "(prefers-reduced-motion: reduce)";
      },
      addEventListener: (_: string, listener: () => void) => {
        tell = listener;
      },
      removeEventListener: vi.fn(),
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const settle = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it("moves by default and holds still when always calm is chosen", async () => {
    const { result, rerender } = renderHook(({ on }) => useCalm(on), {
      initialProps: { on: false },
    });
    await settle(0);
    expect(result.current).toBe(false);
    rerender({ on: true });
    expect(result.current).toBe(true);
  });

  it("holds still until it knows about the battery, each time it has to ask", async () => {
    let answer: (onBattery: boolean) => void = () => {};
    const wait = () => new Promise<boolean>((resolve) => (answer = resolve));
    vi.mocked(invokeMaybe).mockImplementation(wait);
    const { result, rerender } = renderHook(({ on }) => useCalm(on), {
      initialProps: { on: false },
    });
    expect(result.current).toBe(true);
    answer(false);
    await settle(0);
    expect(result.current).toBe(false);
    rerender({ on: true });
    rerender({ on: false });
    expect(result.current).toBe(true);
    answer(false);
    await settle(0);
    expect(result.current).toBe(false);
  });

  it("follows Reduce Motion while the app is open", async () => {
    const { result } = renderHook(() => useCalm(false));
    await settle(0);
    reduced = true;
    act(() => tell());
    expect(result.current).toBe(true);
    reduced = false;
    act(() => tell());
    await settle(0);
    expect(result.current).toBe(false);
  });

  it("notices an unplugged charger within a minute, and asks no more often", async () => {
    const { result, unmount } = renderHook(() => useCalm(false));
    await settle(0);
    vi.mocked(invokeMaybe).mockResolvedValue(true);
    await settle(59_000);
    expect(result.current).toBe(false);
    await settle(1_000);
    expect(result.current).toBe(true);
    expect(invokeMaybe).toHaveBeenCalledTimes(2);
    unmount();
    await settle(300_000);
    expect(invokeMaybe).toHaveBeenCalledTimes(2);
  });

  it("moves again within a minute of being plugged in", async () => {
    vi.mocked(invokeMaybe).mockResolvedValue(true);
    const { result } = renderHook(() => useCalm(false));
    await settle(0);
    expect(result.current).toBe(true);
    vi.mocked(invokeMaybe).mockResolvedValue(false);
    await settle(60_000);
    expect(result.current).toBe(false);
  });

  it("does not ask about the battery while something else keeps it still", async () => {
    const { result, rerender } = renderHook(({ on }) => useCalm(on), {
      initialProps: { on: true },
    });
    await settle(180_000);
    expect(invokeMaybe).not.toHaveBeenCalled();
    rerender({ on: false });
    await settle(0);
    expect(invokeMaybe).toHaveBeenCalledTimes(1);
    reduced = true;
    act(() => tell());
    await settle(180_000);
    expect(invokeMaybe).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(true);
  });

  it("keeps moving when the power state cannot be read", async () => {
    vi.mocked(invokeMaybe).mockResolvedValue(null);
    const { result } = renderHook(() => useCalm(false));
    await settle(0);
    expect(result.current).toBe(false);
  });
});
