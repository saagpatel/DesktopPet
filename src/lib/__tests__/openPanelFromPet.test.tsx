import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { useCarry } from "../../hooks/useCarry";
import { openPanelFromPet } from "../openPanelFromPet";

const MAC = "Macintosh; Intel Mac OS X 10_15_7";

describe("openPanelFromPet", () => {
  const onHold = vi.fn();
  const onPat = vi.fn();
  const onMouseDown = vi.fn();
  let stop = () => {};

  function Pet() {
    const carry = useCarry({
      onHold,
      onPat,
      onLift: vi.fn(),
      onMove: vi.fn(),
    });
    return <div data-testid="pet" onMouseDown={onMouseDown} {...carry} />;
  }

  function startOn(system: string) {
    const agent = vi.spyOn(navigator, "userAgent", "get");
    agent.mockReturnValue(`Mozilla/5.0 (${system}) AppleWebKit/605.1.15`);
    stop = openPanelFromPet();
    agent.mockRestore();
  }

  /** What the page gets for one press, in this order. */
  async function press(how: MouseEventInit) {
    await act(async () => {
      for (const kind of ["pointerdown", "mousedown", "pointerup", "click"]) {
        const event = new MouseEvent(kind, {
          bubbles: true,
          cancelable: true,
          detail: 1,
          ...how,
        });
        Object.assign(event, { pointerId: 1, pointerType: "mouse" });
        fireEvent(screen.getByTestId("pet"), event);
      }
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(invoke).mockResolvedValue(undefined);
    HTMLElement.prototype.setPointerCapture = vi.fn();
    render(<Pet />);
  });

  afterEach(() => stop());

  it("opens the panel instead of the browser's menu", () => {
    startOn(MAC);
    const allowed = fireEvent.contextMenu(screen.getByTestId("pet"));
    expect(allowed).toBe(false);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("show_panel", undefined);
  });

  it.each([
    ["a right press", MAC, { button: 2 }, 0],
    ["a Control press on a Mac", MAC, { ctrlKey: true }, 0],
    ["a Control press on Windows", "Windows NT 10.0", { ctrlKey: true }, 1],
    ["a Control press on Linux", "X11; Linux x86_64", { ctrlKey: true }, 1],
    ["a plain press", MAC, {}, 1],
  ])("%s reaches the pet or not", async (_name, system, how, times) => {
    startOn(system);
    await press(how);
    expect(onMouseDown).toHaveBeenCalledTimes(times);
    expect(onHold.mock.calls).toEqual(times ? [[true], [false]] : []);
    expect(onPat).toHaveBeenCalledTimes(times);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("takes everything back when it is stopped", async () => {
    startOn(MAC);
    stop();
    await press({ ctrlKey: true });
    expect(onMouseDown).toHaveBeenCalledOnce();
    expect(onHold).toHaveBeenCalledWith(true);
    expect(onPat).toHaveBeenCalledOnce();
    expect(fireEvent.contextMenu(screen.getByTestId("pet"))).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });
});
