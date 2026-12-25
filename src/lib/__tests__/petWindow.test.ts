import {
  availableMonitors,
  type Monitor,
  type Window,
} from "@tauri-apps/api/window";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clampWindowRectToVisibleArea,
  repairPetWindowPosition,
} from "../petWindow";

vi.mock("@tauri-apps/api/window", () => {
  class Place {
    constructor(
      readonly x: number,
      readonly y: number,
    ) {}
  }
  return {
    LogicalPosition: class LogicalPosition extends Place {},
    PhysicalPosition: class PhysicalPosition extends Place {},
    availableMonitors: vi.fn(),
  };
});

describe("petWindow repair", () => {
  /** Each screen and the window in its own pixels, as the system reports them. */
  const screens = (
    ...list: [x: number, w: number, h: number, scale: number][]
  ) =>
    vi.mocked(availableMonitors).mockResolvedValue(
      list.map(([x, width, height, scaleFactor]) => {
        const position = { x, y: 0 };
        const workArea = { position, size: { width, height } };
        return { workArea, scaleFactor } as Monitor;
      }),
    );
  const petAt = (x: number, y: number, scale = 1) => {
    const setPosition = vi.fn();
    const size = { width: 380 * scale, height: 380 * scale };
    const pet = {
      outerPosition: async () => ({ x, y }),
      outerSize: async () => size,
      scaleFactor: async () => scale,
      setPosition,
    } as unknown as Window;
    return { pet, setPosition };
  };
  const system = (name: string) =>
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(name);
  afterEach(() => vi.restoreAllMocks());

  it.each([true, false])(
    "asks right before it moves the window (may move: %s)",
    async (free) => {
      screens([0, 1440, 900, 1]);
      const { pet, setPosition } = petAt(-100, 100);
      expect(await repairPetWindowPosition(pet, () => free)).toBe(free);
      expect(setPosition).toHaveBeenCalledTimes(free ? 1 : 0);
    },
  );

  // 1440 by 900 points at twice the pixels, and 1920 by 1080 on its right.
  const two: Parameters<typeof screens> = [
    [0, 2880, 1800, 2],
    [1440, 1920, 1080, 1],
  ];

  it.each([
    ["a Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"],
    ["Linux", "Mozilla/5.0 (X11; Linux x86_64)"],
  ])("finds a pet below a screen of another scale on %s", async (_, name) => {
    system(name);
    screens(...two);
    const { pet, setPosition } = petAt(1600, 1200);
    expect(await repairPetWindowPosition(pet)).toBe(true);
    const [to] = setPosition.mock.lastCall!;
    expect(to).toEqual({ x: 1600, y: 684 });
    expect(to.constructor.name).toBe("LogicalPosition");
  });

  it("leaves a pet that is in sight on either screen of that Mac", async () => {
    system("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    screens(...two);
    for (const { pet, setPosition } of [
      petAt(2000, 600),
      petAt(2000, 1000, 2),
    ]) {
      expect(await repairPetWindowPosition(pet)).toBe(false);
      expect(setPosition).not.toHaveBeenCalled();
    }
  });

  it("counts in pixels on Windows", async () => {
    system("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    screens([0, 2880, 1800, 2], [2880, 1920, 1080, 1]);
    const { pet, setPosition } = petAt(3400, 1200);
    expect(await repairPetWindowPosition(pet)).toBe(true);
    const [to] = setPosition.mock.lastCall!;
    expect(to).toEqual({ x: 3400, y: 684 });
    expect(to.constructor.name).toBe("PhysicalPosition");
  });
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
