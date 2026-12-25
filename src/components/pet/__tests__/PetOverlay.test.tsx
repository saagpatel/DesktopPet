import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { repairPetWindowPosition } from "../../../lib/petWindow";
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

describe("PetOverlay", () => {
  let saved: { alwaysCalm: boolean };

  beforeEach(() => {
    vi.useFakeTimers();
    HTMLElement.prototype.setPointerCapture = vi.fn();
    vi.mocked(repairPetWindowPosition).mockClear();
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
  });
});
