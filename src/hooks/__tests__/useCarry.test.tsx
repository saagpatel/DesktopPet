import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { inTurn } from "../../lib/windowTurns";
import { useCarry } from "../useCarry";

const setPosition = vi.fn();
const outerPosition = vi.fn();
vi.mock("@tauri-apps/api/window", () => ({
  LogicalPosition: class {
    constructor(
      readonly x: number,
      readonly y: number,
    ) {}
  },
  getCurrentWindow: () => ({
    // A Retina screen: 800, 600 in real pixels is 400, 300 in points.
    outerPosition: () => outerPosition(),
    scaleFactor: async () => 2,
    setPosition,
  }),
}));

describe("useCarry", () => {
  const seen = {
    onHold: vi.fn(),
    onLift: vi.fn(),
    onMove: vi.fn(),
    onPat: vi.fn(),
  };

  function Pet() {
    return <div data-testid="pet" {...useCarry(seen)} />;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setPosition.mockResolvedValue(undefined);
    outerPosition.mockResolvedValue({ x: 800, y: 600 });
    HTMLElement.prototype.setPointerCapture = vi.fn();
    render(<Pet />);
  });

  const send = async (
    kind:
      | "pointerDown"
      | "pointerMove"
      | "pointerUp"
      | "pointerCancel"
      | "lostPointerCapture"
      | "click",
    screenX = 0,
    screenY = 0,
    {
      button = 0,
      buttons = kind === "pointerMove" ? 1 : 0,
      detail = 1,
      pointerId = 1,
      isPrimary = undefined as boolean | undefined,
      pointerType = "touch",
    } = {},
  ) => {
    await act(async () => {
      const event = new MouseEvent(kind.toLowerCase(), {
        bubbles: true,
        screenX,
        screenY,
        button,
        buttons,
        detail,
      });
      Object.assign(event, {
        pointerId,
        isPrimary: isPrimary ?? pointerId === 1,
        pointerType,
      });
      fireEvent(screen.getByTestId("pet"), event);
    });
  };

  const holds = () => seen.onHold.mock.calls.map(([held]) => held);

  it("follows the first finger only, until it is lifted", async () => {
    await send("pointerDown", 0, 0);
    await send("pointerMove", 40, 0);
    setPosition.mockClear();
    const second = { pointerId: 2 };
    await send("pointerDown", 200, 0, second);
    await send("pointerMove", 300, 0, second);
    await send("pointerUp", 300, 0, second);
    expect(setPosition).not.toHaveBeenCalled();
    expect(holds()).toEqual([true]);
    await send("pointerMove", 50, 0);
    expect(setPosition).toHaveBeenLastCalledWith({ x: 450, y: 300 });
    await send("pointerUp", 50, 0);
    await send("pointerDown", 0, 0, second);
    expect(holds()).toEqual([true, false, true]);
  });

  it("lets go of a finger whose end never arrived when a new first one comes", async () => {
    await send("pointerDown", 0, 0);
    await send("pointerMove", 40, 0);
    // A mouse is the first of its own kind, and does not end the finger.
    await send("pointerDown", 0, 0, {
      pointerId: 3,
      isPrimary: true,
      pointerType: "mouse",
    });
    expect(holds()).toEqual([true]);
    const next = { pointerId: 2, isPrimary: true };
    await send("pointerDown", 0, 0, next);
    expect(holds()).toEqual([true, false, true]);
    await send("pointerMove", 10, 0, next);
    expect(setPosition).toHaveBeenLastCalledWith({ x: 410, y: 300 });
  });

  it("treats a press that hardly moves as a pat", async () => {
    await send("pointerDown", 500, 500);
    await send("pointerMove", 502, 501);
    await send("pointerUp", 502, 501);
    await send("click", 502, 501);
    expect(holds()).toEqual([true, false]);
    expect(seen.onLift).not.toHaveBeenCalled();
    expect(setPosition).not.toHaveBeenCalled();
    expect(seen.onPat).toHaveBeenCalledTimes(1);
  });

  it("keeps the window under the hand and says when it is let go", async () => {
    await send("pointerDown", 500, 500);
    await send("pointerMove", 530, 480);
    await send("pointerMove", 560, 520);
    expect(setPosition).toHaveBeenLastCalledWith({ x: 460, y: 320 });
    await send("pointerUp", 560, 520);
    await send("lostPointerCapture");
    await send("click", 560, 520);
    expect(holds()).toEqual([true, false]);
    expect(seen.onLift).toHaveBeenCalledExactlyOnceWith({ x: 530, y: 480 });
    expect(seen.onMove).toHaveBeenLastCalledWith({ x: 560, y: 520 });
    expect(seen.onPat).not.toHaveBeenCalled();
  });

  it.each([
    ["no button", 0],
    ["only another button", 2],
  ])("lets go when %s is down and no release arrived", async (_, buttons) => {
    await send("pointerDown", 0, 0);
    await send("pointerMove", 40, 0);
    setPosition.mockClear();
    await send("pointerMove", 90, 0, { buttons });
    expect(holds()).toEqual([true, false]);
    await send("pointerMove", 120, 0);
    expect(setPosition).not.toHaveBeenCalled();
  });

  it("lets go first when a press follows a release that never arrived", async () => {
    await send("pointerDown", 0, 0);
    await send("pointerMove", 40, 0);
    await send("pointerDown", 40, 0);
    expect(holds()).toEqual([true, false, true]);
    // The new press is one of its own: it can be a pat.
    await send("pointerUp", 40, 0);
    await send("click", 40, 0);
    expect(holds()).toEqual([true, false, true, false]);
    expect(seen.onPat).toHaveBeenCalledTimes(1);
  });

  it("keeps hold when another button is pressed on the way", async () => {
    await send("pointerDown", 0, 0);
    await send("pointerMove", 40, 0);
    await send("pointerDown", 40, 0, { button: 2 });
    expect(holds()).toEqual([true]);
  });

  it("does not take a press that the system cancels for a pat", async () => {
    await send("pointerDown", 0, 0);
    await send("pointerCancel");
    expect(seen.onPat).not.toHaveBeenCalled();
    expect(holds()).toEqual([true, false]);
  });

  it("can be patted without a pointer, also after a drag", async () => {
    await send("pointerDown", 0, 0);
    await send("pointerMove", 40, 0);
    await send("pointerUp", 40, 0);
    await send("click", 0, 0, { detail: 0 });
    expect(seen.onPat).toHaveBeenCalledTimes(1);
  });

  it("does not lose a drag that is over before the window answers", async () => {
    let answer = (_: { x: number; y: number }) => {};
    outerPosition.mockReturnValueOnce(
      new Promise((done) => {
        answer = done;
      }),
    );
    await send("pointerDown", 0, 0);
    await send("pointerMove", 30, 10);
    await send("pointerUp", 30, 10);
    expect(setPosition).not.toHaveBeenCalled();
    await act(async () => answer({ x: 800, y: 600 }));
    expect(setPosition).toHaveBeenCalledExactlyOnceWith({ x: 430, y: 310 });
  });

  it("does not lose it either when the next press comes before the answer", async () => {
    // The window is where it was moved to last, and says so late.
    let at = { x: 800, y: 600 };
    setPosition.mockImplementation(async ({ x, y }) => {
      at = { x: x * 2, y: y * 2 };
    });
    let answer = () => {};
    outerPosition
      .mockReturnValueOnce(new Promise((done) => (answer = () => done(at))))
      .mockImplementation(async () => at);
    await send("pointerDown", 0, 0);
    await send("pointerMove", 30, 0);
    await send("pointerUp", 30, 0);
    await send("pointerDown", 30, 0);
    await send("pointerMove", 35, 0);
    await act(async () => answer());
    expect(setPosition).toHaveBeenLastCalledWith({ x: 435, y: 300 });
  });

  it("takes hold only after another move of the window has arrived", async () => {
    let arrive = () => {};
    void inTurn(() => new Promise<void>((done) => (arrive = done)));
    await send("pointerDown", 0, 0);
    await send("pointerMove", 10, 0);
    expect(outerPosition).not.toHaveBeenCalled();
    outerPosition.mockResolvedValue({ x: 900, y: 600 });
    await act(async () => arrive());
    expect(setPosition).toHaveBeenLastCalledWith({ x: 460, y: 300 });
  });

  it("keeps the browser from dragging the picture instead", () => {
    const event = new MouseEvent("dragstart", {
      bubbles: true,
      cancelable: true,
    });
    fireEvent(screen.getByTestId("pet"), event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("skips to the newest place when the window is slow to move", async () => {
    let finish = () => {};
    setPosition.mockImplementationOnce(
      () => new Promise<void>((done) => (finish = done)),
    );
    await send("pointerDown", 0, 0);
    for (const x of [10, 20, 30, 40]) await send("pointerMove", x, 0);
    expect(setPosition).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(setPosition).toHaveBeenCalledTimes(2);
    expect(setPosition).toHaveBeenLastCalledWith({ x: 440, y: 300 });
  });

  it("starts from where the last drag ends, not from where it still is", async () => {
    let finish = () => {};
    setPosition.mockImplementationOnce(
      () => new Promise<void>((done) => (finish = done)),
    );
    await send("pointerDown", 0, 0);
    await send("pointerMove", 40, 0);
    await send("pointerUp", 40, 0);
    outerPosition.mockClear();
    await send("pointerDown", 40, 0);
    await send("pointerMove", 50, 0);
    expect(outerPosition).not.toHaveBeenCalled();
    outerPosition.mockResolvedValue({ x: 880, y: 600 });
    await act(async () => finish());
    expect(setPosition).toHaveBeenLastCalledWith({ x: 450, y: 300 });
  });

  it("ignores the other mouse buttons", async () => {
    await send("pointerDown", 0, 0, { button: 2 });
    await send("pointerMove", 90, 90);
    await send("pointerUp", 90, 90);
    expect(holds()).toEqual([]);
    expect(seen.onPat).not.toHaveBeenCalled();
  });
});
