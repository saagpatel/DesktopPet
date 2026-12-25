import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultPet } from "../../../hooks/usePet";
import {
  EVENT_PET_STATE_CHANGED,
  EVENT_SETTINGS_CHANGED,
} from "../../../lib/events";
import { repairPetWindowPosition } from "../../../lib/petWindow";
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

const startSettings = {
  alwaysCalm: false,
  animationBudget: "medium",
  focusModeEnabled: false,
  quietModeEnabled: true,
};

describe("PetOverlay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    HTMLElement.prototype.setPointerCapture = vi.fn();
    vi.mocked(repairPetWindowPosition).mockClear();
    vi.mocked(invokeMaybe).mockReset();
    vi.mocked(invokeMaybe).mockResolvedValue(null);
    starts({});
  });
  afterEach(() => {
    // Before the clock goes: a spy that stays would ask the old one for frames.
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const show = async () => {
    const { container } = render(<PetOverlay />);
    // First the settings are read, and then the battery, if they leave it to that.
    await pass(0);
    await pass(0);
    return {
      /** What the pet is doing, read from its animation. */
      shows: () =>
        container
          .querySelector("[class*='anim-']")
          ?.className.match(/anim-(?!budget)(\w+)/)?.[1],
      still: () => container.querySelector<HTMLElement>(".pet-still"),
      says: () => container.querySelector("img")!.alt,
      pat: () => fireEvent.click(container.querySelector("img")!),
      html: () => container.innerHTML,
      worn: () =>
        [...container.querySelectorAll("span")].map((item) => item.textContent),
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

  /** What the backend answers when the window asks. */
  const starts = (pet: object, settings: object = {}) =>
    vi
      .mocked(invokeOr)
      .mockImplementation(async (command) =>
        command === "get_settings"
          ? { ...startSettings, ...settings }
          : { ...defaultPet, ...pet },
      );

  it("moves when calm is off", async () => {
    starts({ animationState: "working" });
    const pet = await show();
    expect(pet.still()).toBeNull();
    expect(pet.shows()).toBe("working");
  });

  it("holds still while the settings are not read, also when that fails", async () => {
    vi.mocked(invokeOr).mockImplementation(async (command, _, instead) =>
      command === "get_settings" ? instead : defaultPet,
    );
    const pet = await show();
    expect(pet.still()).not.toBeNull();
    expect(pet.shows()).toBeUndefined();
  });

  it("holds the still pose of its mood when always calm is on", async () => {
    starts({ animationState: "working" }, { alwaysCalm: true });
    const pet = await show();
    expect(pet.still()?.dataset.mood).toBe("working");
    expect(pet.shows()).toBeUndefined();
  });

  it("answers a pat with its eyes and keeps its pose when calm", async () => {
    starts({ animationState: "working" }, { alwaysCalm: true });
    const pet = await show();
    const eyes = pet.still()!.innerHTML;
    pet.pat();
    expect(pet.still()!.dataset).toMatchObject({
      mood: "working",
      patted: "true",
    });
    expect(pet.still()!.innerHTML).not.toBe(eyes);
    expect(pet.says()).toBe("Penguin stage 1, working, smiling");
    expect(invokeMaybe).toHaveBeenCalledWith("pet_interact", { action: "pet" });
    await pass(1_200);
    expect(pet.still()!.innerHTML).toBe(eyes);
    expect(pet.says()).toBe("Penguin stage 1, working");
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

  it("asks for no frames in a still hand, also when its release is lost", async () => {
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    const pet = await show();
    await pet.hand("pointerdown", 0);
    await pet.hand("pointermove", 60);
    await pass(10_000);
    frames.mockClear();
    await pass(600_000);
    expect(frames).not.toHaveBeenCalled();
    // The same place again, as browsers send it by themselves.
    await pet.hand("pointermove", 60);
    await pass(1_000);
    expect(frames).not.toHaveBeenCalled();
    // It still hangs, and follows the hand again.
    expect(pet.swinging()).toBe(true);
    await pet.hand("pointermove", 120);
    await pass(500);
    expect(frames.mock.calls.length).toBeGreaterThan(20);
    await pet.hand("pointerup", 120);
    await pass(10_000);
    expect(pet.swinging()).toBe(false);
  });

  it("comes to rest and back from the edge when a press follows a lost release", async () => {
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    const pet = await show();
    await pet.hand("pointerdown", 0);
    await pet.hand("pointermove", 60);
    vi.mocked(repairPetWindowPosition).mockClear();
    await pet.hand("pointerdown", 60);
    await pass(5_000);
    expect(repairPetWindowPosition).not.toHaveBeenCalled();
    await pet.hand("pointerup", 60);
    await pass(1_000);
    expect(repairPetWindowPosition).toHaveBeenCalled();
    frames.mockClear();
    await pass(5_000);
    expect(frames).not.toHaveBeenCalled();
  });

  it("draws the grown penguin with wings and feet of their own, unless calm", async () => {
    const grown = { speciesId: "penguin", currentStage: 2 };
    starts(grown);
    const parts = (html: string) => html.split("data-part=").length - 1;
    expect(parts((await show()).html())).toBe(3);
    cleanup();
    starts(grown, { alwaysCalm: true });
    expect(parts((await show()).html())).toBe(0);
  });

  it("can be carried when calm, without swinging", async () => {
    starts({}, { alwaysCalm: true });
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
    expect(mayMove()).toBe(false);
    vi.mocked(repairPetWindowPosition).mockClear();
    // A press that never became a drag ends too.
    await pet.hand("pointerup", 60);
    expect(mayMove()).toBe(true);
    await pass(1_000);
    expect(repairPetWindowPosition).toHaveBeenCalled();
  });

  it.each(["sleeping", "constructor", ""])(
    "rests when the saved state is %j, which has no pose",
    async (animationState) => {
      starts({ animationState }, { alwaysCalm: true });
      const pet = await show();
      expect(pet.still()?.dataset.mood).toBe("idle");
    },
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
        get_settings: { ...startSettings, alwaysCalm: true },
      };
      let tell = () => {};
      vi.mocked(listenSafe).mockImplementation(async (event, listener) => {
        if (event === on)
          tell = () =>
            listener({ event, id: 1, payload: saved[read] as never });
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
        get_settings: startSettings,
      };
      act(() => tell());
      await act(async () => answers[2]());
      await pass(0);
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
    let settings: typeof startSettings;
    let poses: number;
    let change: (next: Partial<PetState>) => void;
    /** Does what the backend does when a pose is over. */
    let settle: (poseId: unknown) => void;

    /** A backend that keeps the pet's state and tells about each change. */
    beforeEach(() => {
      phase = "idle";
      stored = defaultPet;
      settings = { ...startSettings };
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
        command === "get_settings" ? settings : stored,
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
    const requests = () =>
      vi
        .mocked(invokeMaybe)
        .mock.calls.filter(([command]) => command === "settle_pet").length;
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

    it.each([
      ["a meal", "celebrating", "always calm"],
      ["a nap", "break", "always calm"],
      ["a meal", "celebrating", "Reduce Motion"],
      ["a nap", "break", "Reduce Motion"],
    ])("ends the still pose of %s (%s) with %s", async (_, state, why) => {
      settings.alwaysCalm = why === "always calm";
      vi.stubGlobal("matchMedia", () => ({
        matches: why === "Reduce Motion",
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      const pet = await show();
      await does(state);
      await pass(5_999);
      expect(pet.still()?.dataset.mood).toBe(state);
      await pass(1);
      expect(pet.still()?.dataset.mood).toBe("idle");
    });

    it("smiles for a moment when the pat comes from the panel", async () => {
      settings.alwaysCalm = true;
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

    it("smiles too when the pat completes a quest at once", async () => {
      settings.alwaysCalm = true;
      const pet = await show();
      await act(async () => {
        change(pose("clicked"));
        change(pose("celebrating"));
      });
      expect(pet.still()!.dataset).toMatchObject({
        mood: "celebrating",
        patted: "true",
      });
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
      expect(requests()).toBe(1);
    });

    it("leaves the step from a finished session to the timer", async () => {
      phase = "celebrating";
      const pet = await show();
      await does("evolving");
      await pass(6_000);
      expect(pet.shows()).toBe("evolving");
    });

    it.each([
      ["nap", "break"],
      ["second meal", "celebrating"],
    ])("gives a %s its own full moment", async (_, second) => {
      const pet = await show();
      await does("celebrating");
      await pass(5_000);
      await does(second);
      await pass(5_000);
      expect(pet.shows()).toBe(second);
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
      expect(requests()).toBe(1);
    });

    it("asks less and less often while the requests fail", async () => {
      await show();
      const asked: number[] = [];
      vi.mocked(invokeMaybe).mockImplementation(async (command) => {
        if (command === "settle_pet") asked.push(Date.now() - start);
        return null;
      });
      const start = Date.now();
      await does("celebrating");
      await pass(205_000);
      const seconds = [6, 11, 21, 41, 81, 141, 201];
      expect(asked).toEqual(seconds.map((second) => second * 1_000));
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
