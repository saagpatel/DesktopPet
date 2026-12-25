import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCarry } from "../useCarry";

const setPosition = vi.fn();
vi.mock("@tauri-apps/api/window", () => ({
  LogicalPosition: class {
    constructor(
      readonly x: number,
      readonly y: number,
    ) {}
  },
  getCurrentWindow: () => ({
    // A Retina screen: 800, 600 in real pixels is 400, 300 in points.
    outerPosition: async () => ({ x: 800, y: 600 }),
    scaleFactor: async () => 2,
    setPosition,
  }),
}));

describe("useCarry", () => {
  const seen = { onLift: vi.fn(), onMove: vi.fn(), onDrop: vi.fn() };

  function Pet() {
    return <div data-testid="pet" {...useCarry(seen)} />;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setPosition.mockResolvedValue(undefined);
    HTMLElement.prototype.setPointerCapture = vi.fn();
    render(<Pet />);
  });

  const send = async (
    kind: "pointerDown" | "pointerMove" | "pointerUp" | "lostPointerCapture",
    screenX = 0,
    screenY = 0,
    button = 0,
  ) => {
    await act(async () => {
      const event = new MouseEvent(kind.toLowerCase(), {
        bubbles: true,
        screenX,
        screenY,
        button,
      });
      fireEvent(screen.getByTestId("pet"), event);
    });
  };

  it("treats a press that hardly moves as a pat", async () => {
    await send("pointerDown", 500, 500);
    await send("pointerMove", 502, 501);
    await send("pointerUp", 502, 501);
    expect(seen.onLift).not.toHaveBeenCalled();
    expect(setPosition).not.toHaveBeenCalled();
    expect(seen.onDrop).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("keeps the window under the hand and says when it is let go", async () => {
    await send("pointerDown", 500, 500);
    await send("pointerMove", 530, 480);
    await send("pointerMove", 560, 520);
    expect(setPosition).toHaveBeenLastCalledWith({ x: 460, y: 320 });
    await send("pointerUp", 560, 520);
    await send("lostPointerCapture");
    expect(seen.onLift).toHaveBeenCalledTimes(1);
    expect(seen.onDrop).toHaveBeenCalledExactlyOnceWith(true);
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

  it("ignores the other mouse buttons", async () => {
    await send("pointerDown", 0, 0, 2);
    await send("pointerMove", 90, 90);
    await send("pointerUp", 90, 90);
    expect(seen.onLift).not.toHaveBeenCalled();
    expect(seen.onDrop).not.toHaveBeenCalled();
  });
});
