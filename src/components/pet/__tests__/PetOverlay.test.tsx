import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT_PET_STATE_CHANGED } from "../../../lib/events";
import { repairPetWindowPosition } from "../../../lib/petWindow";
import {
  invokeMaybe,
  invokeOr,
  invokeQuiet,
  listenSafe,
} from "../../../lib/tauri";
import { PetOverlay } from "../PetOverlay";

vi.mock("../../../lib/tauri", async (original) => ({
  ...(await original<typeof import("../../../lib/tauri")>()),
  invokeMaybe: vi.fn(async () => null),
  invokeOr: vi.fn(),
  invokeQuiet: vi.fn(),
  listenSafe: vi.fn(async () => () => {}),
}));
vi.mock("../../../lib/petWindow", () => ({
  repairPetWindowPosition: vi.fn(async () => {}),
}));
let windowMoved = () => {};
vi.mock("@tauri-apps/api/window", () => ({
  LogicalPosition: class {},
  getCurrentWindow: () => ({
    onMoved: async (listener: () => void) => {
      windowMoved = listener;
      return () => {};
    },
    outerPosition: async () => ({ x: 0, y: 0 }),
    scaleFactor: async () => 1,
    setPosition: async () => {},
  }),
}));

const LASTING: Record<string, string | undefined> = {
  idle: "idle",
  work: "working",
  break: "break",
};

describe("PetOverlay", () => {
  let saved: { alwaysCalm: boolean };

  beforeEach(() => {
    vi.useFakeTimers();
    HTMLElement.prototype.setPointerCapture = vi.fn();
    vi.mocked(repairPetWindowPosition).mockClear();
    saved = { alwaysCalm: false };
    vi.mocked(invokeMaybe).mockClear();
    vi.mocked(invokeQuiet).mockReset();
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
      worn: () =>
        [...container.querySelectorAll("span")].map((item) => item.textContent),
      pat: () => fireEvent.click(container.querySelector("img")!),
      swinging: () => container.querySelector("[data-swinging]") !== null,
      hand: (kind: "pointerdown" | "pointermove" | "pointerup", at: number) =>
        act(async () => {
          fireEvent(
            container.querySelector("img")!,
            new MouseEvent(kind, {
              bubbles: true,
              screenX: at,
              screenY: at,
              buttons: kind === "pointermove" ? 1 : 0,
            }),
          );
        }),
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

  it("swings while it is carried and comes to rest after", async () => {
    const pet = await show();
    await pet.hand("pointerdown", 0);
    for (const at of [20, 60, 120]) {
      await pet.hand("pointermove", at);
      await pass(32);
    }
    expect(pet.swinging()).toBe(true);
    await pet.hand("pointerup", 120);
    await pass(10_000);
    expect(pet.swinging()).toBe(false);
  });

  it("asks for no frames at rest, before and after it is carried", async () => {
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    const pet = await show();
    await pass(5_000);
    expect(frames).not.toHaveBeenCalled();

    await pet.hand("pointerdown", 0);
    await pet.hand("pointermove", 60);
    await pass(500);
    expect(frames.mock.calls.length).toBeGreaterThan(20);

    await pet.hand("pointerup", 60);
    await pass(5_000);
    frames.mockClear();
    await pass(60_000);
    expect(frames).not.toHaveBeenCalled();
  });

  it("comes to rest and back from the edge when a press follows a lost release", async () => {
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    const pet = await show();
    await pet.hand("pointerdown", 0);
    await pet.hand("pointermove", 60);
    vi.mocked(repairPetWindowPosition).mockClear();
    await pet.hand("pointerdown", 60);
    await pass(5_000);
    expect(repairPetWindowPosition).toHaveBeenCalled();
    frames.mockClear();
    await pass(5_000);
    expect(frames).not.toHaveBeenCalled();
  });

  it("can be carried when calm, without swinging", async () => {
    saved.alwaysCalm = true;
    const pet = await show();
    await pet.hand("pointerdown", 0);
    await pet.hand("pointermove", 60);
    await pass(32);
    expect(pet.swinging()).toBe(false);
    expect(pet.still()).not.toBeNull();
  });

  it("is brought back from the edge when let go, not in the hand", async () => {
    const pet = await show();
    vi.mocked(repairPetWindowPosition).mockClear();
    await pet.hand("pointerdown", 0);
    await pet.hand("pointermove", 60);
    windowMoved();
    await pass(1_000);
    expect(repairPetWindowPosition).not.toHaveBeenCalled();
    await pet.hand("pointerup", 60);
    await pass(1_000);
    expect(repairPetWindowPosition).toHaveBeenCalled();
    // Lifted again while that one still reads the screens.
    const mayMove = vi.mocked(repairPetWindowPosition).mock.lastCall![1]!;
    expect(mayMove()).toBe(true);
    await pet.hand("pointerdown", 60);
    await pet.hand("pointermove", 120);
    expect(mayMove()).toBe(false);
  });

  it.each(["sleeping", "constructor", ""])(
    "rests when the saved state is %j, which has no pose",
    async (animationState) => {
      saved.alwaysCalm = true;
      vi.mocked(invokeOr).mockImplementation(async (command, _, fallback) =>
        Object.assign(
          fallback as object,
          command === "get_settings" ? saved : { animationState },
        ),
      );
      const pet = await show();
      expect(pet.still()?.dataset.mood).toBe("idle");
    },
  );

  it.each([true, false])(
    "leaves out accessories it does not know (always calm: %s)",
    async (alwaysCalm) => {
      saved.alwaysCalm = alwaysCalm;
      const accessories = ["crown", "constructor", "scarf"];
      vi.mocked(invokeOr).mockImplementation(async (command, _, fallback) =>
        Object.assign(
          fallback as object,
          command === "get_settings" ? saved : { accessories },
        ),
      );
      const pet = await show();
      expect(pet.worn()).toEqual(["🧣"]);
    },
  );

  describe("after a care action", () => {
    let phase: string;
    let stored: Record<string, unknown>;
    let poses: number;
    let change: (next: object) => void;
    /** Does what the backend does when a pose is over. */
    let settle: (poseId: unknown) => void;

    /** A backend that keeps the pet's state and tells about each change. */
    beforeEach(() => {
      phase = "idle";
      stored = {};
      poses = 0;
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
      settle = (poseId) => {
        const lasting = LASTING[phase];
        const over = lasting && poseId === stored.poseId;
        change(
          over && lasting !== stored.animationState ? pose(lasting) : stored,
        );
      };
      vi.mocked(invokeQuiet).mockImplementation((command, args) => {
        if (command === "settle_pet") settle(args?.poseId);
      });
    });
    afterEach(() => {
      vi.mocked(listenSafe).mockImplementation(async () => () => {});
      vi.unstubAllGlobals();
    });
    const pose = (animationState: string) => ({
      animationState,
      poseId: `pose ${(poses += 1)}`,
    });
    const does = (animationState: string) =>
      act(async () => change(pose(animationState)));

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
      expect(invokeQuiet).toHaveBeenCalledTimes(1);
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

    it("gives a second meal its own full moment too", async () => {
      saved.alwaysCalm = true;
      const pet = await show();
      await does("celebrating");
      await pass(5_000);
      await does("celebrating");
      await pass(5_000);
      expect(pet.still()?.dataset.mood).toBe("celebrating");
      await pass(1_000);
      expect(pet.still()?.dataset.mood).toBe("idle");
    });

    it("does not make a meal longer when the outfit changes", async () => {
      saved.alwaysCalm = true;
      const pet = await show();
      await does("celebrating");
      for (const skin of ["neon", "pixel", "plush"]) {
        await pass(1_900);
        await act(async () => change({ skin }));
      }
      expect(pet.still()?.dataset.mood).toBe("celebrating");
      await pass(300);
      expect(pet.still()?.dataset.mood).toBe("idle");
    });

    it("names the meal it has shown, so a nap it has not heard of stays", async () => {
      saved.alwaysCalm = true;
      const pet = await show();
      await does("celebrating");
      const meal = stored.poseId;
      await pass(5_999);
      // The nap is saved and its event is still on the way.
      stored = { ...stored, ...pose("break") };
      await pass(1);
      expect(invokeQuiet).toHaveBeenLastCalledWith("settle_pet", {
        poseId: meal,
      });
      expect(pet.still()?.dataset.mood).toBe("break");
      await pass(5_999);
      expect(pet.still()?.dataset.mood).toBe("break");
      await pass(1);
      expect(pet.still()?.dataset.mood).toBe("idle");
    });

    it("smiles for a moment when the pat comes from the panel", async () => {
      saved.alwaysCalm = true;
      phase = "work";
      const pet = await show();
      await does("working");
      const eyes = pet.still()!.innerHTML;
      await does("clicked");
      expect(pet.still()!.dataset).toMatchObject({
        mood: "working",
        patted: "true",
      });
      expect(pet.still()!.innerHTML).not.toBe(eyes);
      await pass(1_200);
      expect(pet.still()!.innerHTML).toBe(eyes);
      // A new outfit repeats the same pat. That is not another one.
      await act(async () => change({ skin: "classic" }));
      expect(pet.still()!.innerHTML).toBe(eyes);
      await does("clicked");
      expect(pet.still()!.dataset.patted).toBe("true");
    });

    it("keeps a change that arrives before the first answer", async () => {
      saved.alwaysCalm = true;
      let answer = () => {};
      vi.mocked(invokeOr).mockImplementation(async (command, _, fallback) => {
        if (command === "get_settings") return Object.assign(fallback!, saved);
        const early = { ...(fallback as object) };
        await new Promise<void>((resolve) => (answer = resolve));
        return early;
      });
      const pet = await show();
      stored = { accessories: [], speciesId: "penguin", currentStage: 0 };
      await does("break");
      await act(async () => answer());
      expect(pet.still()?.dataset.mood).toBe("break");
    });
  });
});
