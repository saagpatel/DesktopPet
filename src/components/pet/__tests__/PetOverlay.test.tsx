import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invokeMaybe, invokeOr } from "../../../lib/tauri";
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
});
