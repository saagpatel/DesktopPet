import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT_PET_STATE_CHANGED } from "../../../lib/events";
import { invokeMaybe, invokeOr, listenSafe } from "../../../lib/tauri";
import { PetOverlay } from "../PetOverlay";

vi.mock("../../../lib/tauri", async (original) => ({
  ...(await original<typeof import("../../../lib/tauri")>()),
  invokeMaybe: vi.fn(async () => null),
  invokeOr: vi.fn(),
  listenSafe: vi.fn(async () => () => {}),
}));
vi.mock("../../../lib/petWindow", () => ({
  repairPetWindowPosition: vi.fn(async () => {}),
}));

describe("PetOverlay", () => {
  let saved: { alwaysCalm: boolean };

  beforeEach(() => {
    vi.useFakeTimers();
    saved = { alwaysCalm: false };
    vi.mocked(invokeMaybe).mockClear();
    vi.mocked(invokeOr).mockImplementation(async (command, _args, fallback) =>
      Object.assign(
        fallback as object,
        command === "get_settings" ? saved : { animationState: "working" },
      ),
    );
  });
  afterEach(() => vi.useRealTimers());

  const show = async () => {
    const { container } = render(<PetOverlay />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    return {
      still: () => container.querySelector<HTMLElement>(".pet-still"),
      mover: () => container.querySelector("[class*='anim-']"),
      pat: () => fireEvent.click(container.querySelector("img")!),
    };
  };
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it("moves when calm is off", async () => {
    const pet = await show();
    expect(pet.still()).toBeNull();
    expect(pet.mover()).not.toBeNull();
  });

  it("holds the still pose of its mood when always calm is on", async () => {
    saved.alwaysCalm = true;
    const pet = await show();
    expect(pet.still()?.dataset.mood).toBe("working");
    expect(pet.mover()).toBeNull();
  });

  it("answers a pat with its eyes and keeps its pose when calm", async () => {
    saved.alwaysCalm = true;
    const pet = await show();
    const eyes = pet.still()!.innerHTML;
    pet.pat();
    expect(pet.still()!.dataset).toMatchObject({
      mood: "working",
      patted: "true",
    });
    expect(pet.still()!.innerHTML).not.toBe(eyes);
    expect(invokeMaybe).toHaveBeenCalledWith("pet_interact", { action: "pet" });
    await pass(1_200);
    expect(pet.still()!.innerHTML).toBe(eyes);
  });

  describe("after a care action", () => {
    let phase: string;
    let stored: Record<string, unknown>;
    let change: (next: object) => void;

    /** A backend that keeps the pet's state and tells about each change. */
    beforeEach(() => {
      phase = "idle";
      stored = {};
      let tell = (_: { payload: unknown }) => {};
      vi.mocked(listenSafe).mockImplementation(async (event, listener) => {
        if (event === EVENT_PET_STATE_CHANGED) tell = listener as typeof tell;
        return () => {};
      });
      change = (next) => {
        stored = { ...stored, ...next };
        tell({ payload: stored });
      };
      vi.mocked(invokeOr).mockImplementation(async (command, _, fallback) => {
        if (command === "get_settings") return Object.assign(fallback!, saved);
        return (stored = { ...(fallback as object) });
      });
      vi.mocked(invokeMaybe).mockImplementation(async (command, args) => {
        if (command === "get_timer_runtime") return { phase };
        if (command === "set_pet_animation")
          change({ animationState: args?.animation });
        return null;
      });
    });
    afterEach(() => {
      vi.mocked(listenSafe).mockImplementation(async () => () => {});
      vi.mocked(invokeMaybe).mockImplementation(async () => null);
      vi.unstubAllGlobals();
    });
    const does = (animationState: string) =>
      act(async () => change({ animationState }));

    it.each([
      ["a meal", "celebrating", "always calm"],
      ["a nap", "break", "always calm"],
      ["a meal", "celebrating", "Reduce Motion"],
      ["a nap", "break", "Reduce Motion"],
    ])("ends the pose of %s (%s) with %s", async (_, state, why) => {
      saved.alwaysCalm = why === "always calm";
      vi.stubGlobal("matchMedia", () => ({
        matches: why === "Reduce Motion",
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      const pet = await show();
      await does(state);
      await pass(3_000);
      expect(pet.still()?.dataset.mood).toBe(state);
      await pass(3_000);
      expect(pet.still()?.dataset.mood).toBe("idle");
    });

    it("stops jumping after a meal when it moves", async () => {
      const pet = await show();
      await does("celebrating");
      expect(pet.mover()).toHaveClass("anim-celebrating");
      await pass(6_000);
      expect(pet.mover()).toHaveClass("anim-idle");
    });

    it("goes back to work when it was fed during a session", async () => {
      saved.alwaysCalm = true;
      phase = "work";
      const pet = await show();
      await does("celebrating");
      await pass(6_000);
      expect(pet.still()?.dataset.mood).toBe("working");
    });

    it("keeps the pose of a break for as long as the break", async () => {
      saved.alwaysCalm = true;
      phase = "break";
      const pet = await show();
      await does("break");
      await pass(300_000);
      expect(pet.still()?.dataset.mood).toBe("break");
      expect(invokeMaybe).not.toHaveBeenCalledWith(
        "set_pet_animation",
        expect.anything(),
      );
    });

    it("leaves the step from a finished session to the timer", async () => {
      saved.alwaysCalm = true;
      phase = "celebrating";
      const pet = await show();
      await does("evolving");
      await pass(6_000);
      expect(pet.still()?.dataset.mood).toBe("evolving");
    });

    it("gives a second action its own full moment", async () => {
      saved.alwaysCalm = true;
      const pet = await show();
      await does("celebrating");
      await pass(5_000);
      await does("break");
      await pass(5_000);
      expect(pet.still()?.dataset.mood).toBe("break");
      await pass(1_000);
      expect(pet.still()?.dataset.mood).toBe("idle");
    });
  });
});
