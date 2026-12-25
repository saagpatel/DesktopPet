import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultPet } from "../../../hooks/usePet";
import {
  EVENT_PET_STATE_CHANGED,
  EVENT_SETTINGS_CHANGED,
} from "../../../lib/events";
import { invokeMaybe, invokeOr, listenSafe } from "../../../lib/tauri";
import type { PetState } from "../../../store/types";
import { PetOverlay } from "../PetOverlay";

vi.mock("../../../lib/tauri", async (original) => ({
  ...(await original<typeof import("../../../lib/tauri")>()),
  invokeMaybe: vi.fn(),
  invokeOr: vi.fn(),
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

const startSettings = {
  animationBudget: "medium",
  focusModeEnabled: false,
  quietModeEnabled: true,
};

describe("PetOverlay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(invokeMaybe).mockReset();
    vi.mocked(invokeMaybe).mockResolvedValue(null);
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
      html: () => container.innerHTML,
      worn: () =>
        [...container.querySelectorAll("span")].map((item) => item.textContent),
    };
  };
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  /** What the backend answers when the window asks. */
  const starts = (pet: object, settings: object = {}) =>
    vi
      .mocked(invokeOr)
      .mockImplementation(async (command) =>
        command === "get_settings"
          ? { ...startSettings, ...settings }
          : { ...defaultPet, ...pet },
      );

  it("wears what it knows, and each thing once", async () => {
    const warn = vi.spyOn(console, "error");
    starts({ accessories: ["crown", "scarf", "constructor", "scarf"] });
    const pet = await show();
    expect(pet.worn()).toEqual(["🧣"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["the pet", "get_pet_state", EVENT_PET_STATE_CHANGED],
    ["the settings", "get_settings", EVENT_SETTINGS_CHANGED],
  ])(
    "keeps a change of %s that beats the first answer",
    async (_, read, on) => {
      let saved: Record<string, object> = {
        get_pet_state: defaultPet,
        get_settings: startSettings,
      };
      let tell = () => {};
      vi.mocked(listenSafe).mockImplementation(async (event, listener) => {
        if (event === on)
          tell = () => listener({ event, id: 1, payload: null as never });
        return () => {};
      });
      const answers: (() => void)[] = [];
      vi.mocked(invokeOr).mockImplementation(async (command) => {
        const answer = saved[command];
        if (command === read)
          await new Promise<void>((resolve) => answers.push(resolve));
        return answer;
      });
      const pet = await show();
      const old = pet.html();
      saved = {
        get_pet_state: { ...defaultPet, animationState: "break" },
        get_settings: { ...startSettings, focusModeEnabled: true },
      };
      act(() => tell());
      await act(async () => answers[2]());
      const changed = pet.html();
      expect(changed).not.toBe(old);
      await act(async () => {
        answers[1]();
        answers[0]();
      });
      expect(pet.html()).toBe(changed);
      vi.mocked(listenSafe).mockImplementation(async () => () => {});
    },
  );

  describe("after a care action", () => {
    let phase: string;
    let stored: PetState;
    let poses: number;
    let change: (next: Partial<PetState>) => void;
    /** Does what the backend does when a pose is over. */
    let settle: (poseId: unknown) => void;

    /** A backend that keeps the pet's state and tells about each change. */
    beforeEach(() => {
      phase = "idle";
      stored = defaultPet;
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
      vi.mocked(invokeOr).mockImplementation(async (command) =>
        command === "get_settings" ? startSettings : stored,
      );
      settle = (poseId) => {
        const lasting = LASTING[phase];
        const over = lasting && poseId === stored.poseId;
        change(
          over && lasting !== stored.animationState ? pose(lasting) : stored,
        );
      };
      vi.mocked(invokeMaybe).mockImplementation(async (command, args) => {
        if (command === "settle_pet") settle(args?.poseId);
        return stored;
      });
    });
    afterEach(() => {
      vi.mocked(listenSafe).mockImplementation(async () => () => {});
      vi.unstubAllGlobals();
    });
    const pose = (animationState: string) => ({
      animationState: animationState as PetState["animationState"],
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
      expect(invokeMaybe).toHaveBeenCalledTimes(1);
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
      expect(invokeMaybe).toHaveBeenLastCalledWith("settle_pet", {
        poseId: meal,
      });
      expect(pet.shows()).toBe("break");
      await pass(5_999);
      expect(pet.shows()).toBe("break");
      await pass(1);
      expect(pet.shows()).toBe("idle");
    });

    it("asks again when the request failed, until the pose is over", async () => {
      const pet = await show();
      vi.mocked(invokeMaybe).mockResolvedValueOnce(null);
      await does("celebrating");
      await pass(6_000);
      expect(pet.shows()).toBe("celebrating");
      await pass(5_000);
      expect(pet.shows()).toBe("idle");
      vi.mocked(invokeMaybe).mockClear();
      await pass(60_000);
      // Only the new idle pose asks, once.
      expect(invokeMaybe).toHaveBeenCalledTimes(1);
    });

    it("stops asking about a pose that has changed", async () => {
      await show();
      const meal = pose("celebrating");
      await act(async () => change(meal));
      vi.mocked(invokeMaybe).mockResolvedValueOnce(null);
      await pass(6_000);
      await does("break");
      vi.mocked(invokeMaybe).mockClear();
      await pass(60_000);
      expect(invokeMaybe).not.toHaveBeenCalledWith("settle_pet", {
        poseId: meal.poseId,
      });
    });
  });
});
