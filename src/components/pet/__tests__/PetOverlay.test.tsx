import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT_PET_STATE_CHANGED } from "../../../lib/events";
import { invokeOr, invokeQuiet, listenSafe } from "../../../lib/tauri";
import { PetOverlay } from "../PetOverlay";

vi.mock("../../../lib/tauri", async (original) => ({
  ...(await original<typeof import("../../../lib/tauri")>()),
  invokeOr: vi.fn(),
  invokeQuiet: vi.fn(),
  listenSafe: vi.fn(async () => () => {}),
}));
vi.mock("../../../lib/petWindow", () => ({
  repairPetWindowPosition: vi.fn(async () => {}),
}));

const LASTING: Record<string, string | undefined> = {
  idle: "idle",
  work: "working",
  break: "break",
};

describe("PetOverlay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(invokeQuiet).mockReset();
  });
  afterEach(() => vi.useRealTimers());

  const show = async () => {
    const { container } = render(<PetOverlay />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    return {
      /** What the pet is doing, read from its animation. */
      shows: () =>
        container
          .querySelector("[class*='anim-']")
          ?.className.match(/anim-(?!budget)(\w+)/)?.[1],
      worn: () =>
        [...container.querySelectorAll("span")].map((item) => item.textContent),
    };
  };
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it("leaves out accessories it does not know", async () => {
    const accessories = ["crown", "constructor", "scarf"];
    vi.mocked(invokeOr).mockImplementation(async (command, _, fallback) =>
      Object.assign(
        fallback as object,
        command === "get_settings" ? {} : { accessories },
      ),
    );
    const pet = await show();
    expect(pet.worn()).toEqual(["🧣"]);
  });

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
        if (command === "get_settings") return fallback;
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
      ["a meal", "celebrating"],
      ["a nap", "break"],
    ])("ends the pose of %s (%s)", async (_, state) => {
      const pet = await show();
      await does(state);
      await pass(5_999);
      expect(pet.shows()).toBe(state);
      await pass(1);
      expect(pet.shows()).toBe("idle");
    });

    it("goes back to work when it was fed during a session", async () => {
      phase = "work";
      const pet = await show();
      await does("celebrating");
      await pass(6_000);
      expect(pet.shows()).toBe("working");
    });

    it("keeps the pose of a break for as long as the break", async () => {
      phase = "break";
      const pet = await show();
      await does("break");
      await pass(300_000);
      expect(pet.shows()).toBe("break");
      expect(invokeQuiet).toHaveBeenCalledTimes(1);
    });

    it("leaves the step from a finished session to the timer", async () => {
      phase = "celebrating";
      const pet = await show();
      await does("evolving");
      await pass(6_000);
      expect(pet.shows()).toBe("evolving");
    });

    it("gives a second action its own full moment", async () => {
      const pet = await show();
      await does("celebrating");
      await pass(5_000);
      await does("break");
      await pass(5_000);
      expect(pet.shows()).toBe("break");
      await pass(1_000);
      expect(pet.shows()).toBe("idle");
    });

    it("gives a second meal its own full moment too", async () => {
      const pet = await show();
      await does("celebrating");
      await pass(5_000);
      await does("celebrating");
      await pass(5_000);
      expect(pet.shows()).toBe("celebrating");
      await pass(1_000);
      expect(pet.shows()).toBe("idle");
    });

    it("does not make a meal longer when the outfit changes", async () => {
      const pet = await show();
      await does("celebrating");
      for (const skin of ["neon", "pixel", "plush"]) {
        await pass(1_900);
        await act(async () => change({ skin }));
      }
      expect(pet.shows()).toBe("celebrating");
      await pass(300);
      expect(pet.shows()).toBe("idle");
    });

    it("names the meal it has shown, so a nap it has not heard of stays", async () => {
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
      expect(pet.shows()).toBe("break");
      await pass(5_999);
      expect(pet.shows()).toBe("break");
      await pass(1);
      expect(pet.shows()).toBe("idle");
    });

    it("keeps a change that arrives before the first answer", async () => {
      let answer = () => {};
      vi.mocked(invokeOr).mockImplementation(async (command, _, fallback) => {
        if (command === "get_settings") return fallback;
        const early = { ...(fallback as object) };
        await new Promise<void>((resolve) => (answer = resolve));
        return early;
      });
      const pet = await show();
      stored = { accessories: [], speciesId: "penguin", currentStage: 0 };
      await does("break");
      await act(async () => answer());
      expect(pet.shows()).toBe("break");
    });
  });
});
