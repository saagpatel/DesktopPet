import {
  availableMonitors,
  type Monitor,
  type Window,
} from "@tauri-apps/api/window";
import { describe, expect, it, vi } from "vitest";
import {
  clampWindowRectToVisibleArea,
  repairPetWindowPosition,
} from "../petWindow";

vi.mock("@tauri-apps/api/window", () => ({
  PhysicalPosition: class {},
  availableMonitors: vi.fn(),
}));

describe("petWindow repair", () => {
  it.each([true, false])(
    "asks right before it moves the window (may move: %s)",
    async (free) => {
      const size = { width: 1440, height: 900 };
      vi.mocked(availableMonitors).mockResolvedValue([
        { workArea: { position: { x: 0, y: 0 }, size } } as Monitor,
      ]);
      const setPosition = vi.fn();
      const target = {
        outerPosition: async () => ({ x: -100, y: 100 }),
        outerSize: async () => ({ width: 380, height: 380 }),
        setPosition,
      } as unknown as Window;
      expect(await repairPetWindowPosition(target, () => free)).toBe(free);
      expect(setPosition).toHaveBeenCalledTimes(free ? 1 : 0);
    },
  );
});

describe("petWindow visibility clamp", () => {
  it("keeps an already visible window in place", () => {
    const result = clampWindowRectToVisibleArea(
      {
        x: 100,
        y: 100,
        width: 380,
        height: 380,
      },
      [{ x: 0, y: 0, width: 1440, height: 900 }],
    );

    expect(result).toEqual({
      x: 100,
      y: 100,
      changed: false,
    });
  });

  it("pulls a stranded window back inside the nearest work area", () => {
    const result = clampWindowRectToVisibleArea(
      {
        x: -164,
        y: 1017,
        width: 380,
        height: 380,
      },
      [{ x: 0, y: 0, width: 1512, height: 945 }],
    );

    expect(result.changed).toBe(true);
    expect(result.x).toBeGreaterThanOrEqual(16);
    expect(result.y).toBeLessThanOrEqual(549);
  });

  it("chooses the monitor with the strongest overlap before clamping", () => {
    const result = clampWindowRectToVisibleArea(
      {
        x: 2920,
        y: 40,
        width: 380,
        height: 380,
      },
      [
        { x: 0, y: 0, width: 1512, height: 945 },
        { x: 1512, y: 0, width: 1728, height: 1117 },
      ],
    );

    expect(result.changed).toBe(true);
    expect(result.x).toBeLessThanOrEqual(2844);
    expect(result.x).toBeGreaterThanOrEqual(1528);
    expect(result.y).toBe(40);
  });
});
