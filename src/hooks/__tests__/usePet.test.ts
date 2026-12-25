import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invokeMaybe, invokeOr } from "../../lib/tauri";
import type { PetState } from "../../store/types";
import { defaultPet, usePet } from "../usePet";

// Like the app: a change is saved, every window hears of it, then comes the answer.
const app = vi.hoisted(() => ({
  saved: {} as unknown,
  tell: () => {},
}));

vi.mock("../../lib/tauri", () => ({
  invokeMaybe: vi.fn(async (_command: string, args: object) => {
    app.saved = { ...(app.saved as object), ...args };
    app.tell();
    return app.saved;
  }),
  invokeOr: vi.fn(async () => app.saved),
  listenSafe: vi.fn(async (_event: string, handler: typeof app.tell) => {
    app.tell = handler;
    return () => {};
  }),
}));

describe("usePet", () => {
  const pet = (changes: Partial<PetState>): PetState => ({
    ...defaultPet,
    ...changes,
  });
  const show = async () => {
    const { result } = renderHook(() => usePet());
    await act(async () => {});
    return result;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    app.saved = defaultPet;
    vi.mocked(invokeOr).mockImplementation((async () => app.saved) as never);
  });

  /** Reads that are answered when the test says so, with what was saved when they
   * began. */
  function slowReads() {
    const answers: (() => Promise<void>)[] = [];
    vi.mocked(invokeOr).mockImplementation((() => {
      const saved = app.saved;
      return new Promise((resolve) => {
        answers.push(() => act(async () => resolve(saved)));
      });
    }) as never);
    return answers;
  }

  it("starts with the saved pet", async () => {
    app.saved = pet({ speciesId: "cat", totalPomodoros: 3 });
    const result = await show();
    expect(result.current.pet.speciesId).toBe("cat");
    expect(result.current.stageProgress).toBe(3);
    expect(result.current.progressToNext).toBeLessThanOrEqual(1);
    expect(result.current.stageName).toBe(result.current.species.stageNames[0]);
  });

  it("sends each change and shows it", async () => {
    const result = await show();
    await act(() => result.current.setCustomization("neon", "space"));
    expect(invokeMaybe).toHaveBeenLastCalledWith("set_pet_customization", {
      skin: "neon",
      scene: "space",
    });
    expect(result.current.pet).toMatchObject({ skin: "neon", scene: "space" });
    await act(() => result.current.setSpecies("cat", [0, 5, 15]));
    expect(result.current.species.id).toBe("cat");
    await act(() => result.current.interact("feed"));
    expect(invokeMaybe).toHaveBeenLastCalledWith("pet_interact", {
      action: "feed",
    });
  });

  it("keeps the reward when a care action completes a quest", async () => {
    const result = await show();
    const fed = pet({ affection: 54, lastInteraction: "feed" });
    const rewarded = pet({ affection: 66, lastInteraction: "quest_complete" });
    vi.mocked(invokeMaybe).mockImplementationOnce(async () => {
      app.saved = rewarded;
      app.tell();
      return fed;
    });
    await act(() => result.current.interact("feed"));
    expect(result.current.pet).toEqual(rewarded);
  });

  it("does not let a slow first load undo a change", async () => {
    const answers = slowReads();
    const result = await show();
    app.saved = pet({ affection: 90 });
    act(() => app.tell());
    await answers[2]();
    await answers[1]();
    await answers[0]();
    expect(result.current.pet.affection).toBe(90);
  });

  it("shows the newest of two changes whose reads are answered late", async () => {
    const result = await show();
    const answers = slowReads();
    app.saved = pet({ skin: "neon" });
    act(() => app.tell());
    app.saved = pet({ skin: "pixel" });
    act(() => app.tell());
    await answers[1]();
    await answers[0]();
    expect(result.current.pet.skin).toBe("pixel");
  });

  it("keeps a good read when a newer one fails, and tries that once more", async () => {
    const result = await show();
    const answers = slowReads();
    app.saved = pet({ skin: "neon" });
    act(() => app.tell());
    vi.mocked(invokeOr).mockClear();
    vi.mocked(invokeOr).mockImplementation((async () => null) as never);
    await act(async () => app.tell());
    expect(invokeOr).toHaveBeenCalledTimes(2);
    await answers[0]();
    expect(result.current.pet.skin).toBe("neon");

    app.saved = pet({ skin: "pixel" });
    vi.mocked(invokeOr).mockImplementation((async () => app.saved) as never);
    vi.mocked(invokeOr).mockResolvedValueOnce(null);
    await act(async () => app.tell());
    expect(result.current.pet.skin).toBe("pixel");
  });

  it("shows a saved change when no event comes, and nothing when it is refused", async () => {
    const result = await show();
    app.tell = () => {};
    await act(() => result.current.setCustomization("neon"));
    expect(result.current.pet.skin).toBe("neon");
    vi.mocked(invokeMaybe).mockResolvedValueOnce(null);
    await act(() => result.current.setCustomization("pixel"));
    expect(result.current.pet.skin).toBe("neon");
  });
});
