import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { invokeMaybe, invokeOr } from "../../lib/tauri";
import type { Settings } from "../../store/types";
import { useSettings } from "../useSettings";

// Like the app: a saved change reaches every window as an event.
const windows = vi.hoisted(() => ({
  tell: (_event: { payload: unknown }) => {},
}));

vi.mock("../../lib/tauri", () => ({
  invokeMaybe: vi.fn(async (command: string, args: any) => {
    if (command === "update_settings") {
      const payload = {
        timerPreset: args.patch?.timerPreset || "standard",
        notificationsEnabled:
          args.patch?.notificationsEnabled !== undefined
            ? args.patch.notificationsEnabled
            : true,
        toastNotificationsEnabled:
          args.patch?.toastNotificationsEnabled !== undefined
            ? args.patch.toastNotificationsEnabled
            : false,
        trayBadgeEnabled:
          args.patch?.trayBadgeEnabled !== undefined
            ? args.patch.trayBadgeEnabled
            : true,
        notificationWhitelist: ["session_complete"],
        soundsEnabled:
          args.patch?.soundsEnabled !== undefined
            ? args.patch.soundsEnabled
            : false,
        soundVolume:
          args.patch?.soundVolume !== undefined ? args.patch.soundVolume : 0.7,
        quietModeEnabled:
          args.patch?.quietModeEnabled !== undefined
            ? args.patch.quietModeEnabled
            : true,
        focusModeEnabled:
          args.patch?.focusModeEnabled !== undefined
            ? args.patch.focusModeEnabled
            : false,
        animationBudget: args.patch?.animationBudget || "medium",
        enabledSeasonalPacks: args.patch?.enabledSeasonalPacks || [],
        validatedSpeciesPacks: args.patch?.validatedSpeciesPacks || ["penguin"],
        uiTheme: args.patch?.uiTheme || "sunrise",
        petSkin: args.patch?.petSkin || "classic",
        petScene: args.patch?.petScene || "meadow",
      };
      windows.tell({ payload });
      return payload;
    }
    return null;
  }),
  invokeOr: vi.fn(async (command: string, _args: any, defaultValue: any) => {
    if (command === "get_settings") {
      return {
        timerPreset: "standard",
        notificationsEnabled: true,
        toastNotificationsEnabled: false,
        trayBadgeEnabled: true,
        notificationWhitelist: ["session_complete"],
        soundsEnabled: false,
        soundVolume: 0.7,
        quietModeEnabled: true,
        focusModeEnabled: false,
        animationBudget: "medium",
        enabledSeasonalPacks: [],
        validatedSpeciesPacks: ["penguin"],
        uiTheme: "sunrise",
        petSkin: "classic",
        petScene: "meadow",
      };
    }
    return defaultValue;
  }),
  listenSafe: vi.fn(async (_event: string, handler: typeof windows.tell) => {
    windows.tell = handler;
    return () => {};
  }),
}));

describe("useSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should initialize with default settings", async () => {
    const { result } = renderHook(() => useSettings());

    await waitFor(() => {
      expect(result.current.settings).toBeDefined();
    });

    expect(result.current.settings.uiTheme).toBe("sunrise");
    expect(result.current.settings.notificationsEnabled).toBe(true);
  });

  it("should update a single setting", async () => {
    const { result } = renderHook(() => useSettings());

    await waitFor(() => {
      expect(result.current.settings).toBeDefined();
    });

    const initialTheme = result.current.settings.uiTheme;

    await act(async () => {
      await result.current.updateSettings({ uiTheme: "midnight" });
    });

    await waitFor(() => {
      expect(result.current.settings.uiTheme).not.toBe(initialTheme);
    });
  });

  it("should toggle notifications", async () => {
    const { result } = renderHook(() => useSettings());

    await waitFor(() => {
      expect(result.current.settings).toBeDefined();
    });

    const initialState = result.current.settings.notificationsEnabled;

    await act(async () => {
      await result.current.updateSettings({
        notificationsEnabled: !initialState,
      });
    });

    await waitFor(() => {
      expect(result.current.settings.notificationsEnabled).toBe(!initialState);
    });
  });

  it("should update volume within valid range", async () => {
    const { result } = renderHook(() => useSettings());

    await waitFor(() => {
      expect(result.current.settings).toBeDefined();
    });

    await act(async () => {
      await result.current.updateSettings({ soundVolume: 0.75 });
    });

    await waitFor(() => {
      expect(result.current.settings.soundVolume).toBe(0.75);
    });
  });

  const settings = (changes: Partial<Settings>) =>
    ({ notificationWhitelist: [], ...changes }) as Settings;

  it("keeps both choices when the older answer comes last", async () => {
    const answers: ((settings: Settings) => void)[] = [];
    const wait = () =>
      new Promise<Settings>((resolve) => void answers.push(resolve));
    vi.mocked(invokeMaybe)
      .mockImplementationOnce(wait)
      .mockImplementationOnce(wait);
    const { result } = renderHook(() => useSettings());
    await waitFor(() => expect(invokeOr).toHaveBeenCalled());

    const first = settings({ notificationWhitelist: ["timer_idle"] });
    const both = settings({
      notificationWhitelist: ["timer_idle", "break_start"],
    });
    await act(async () => {
      void result.current.updateSettings({
        toastChoice: { event: "timer_idle", enabled: true },
      });
      void result.current.updateSettings({
        toastChoice: { event: "break_start", enabled: true },
      });
      windows.tell({ payload: first });
      windows.tell({ payload: both });
      answers[1](both);
    });
    await act(async () => answers[0](first));

    expect(result.current.settings.notificationWhitelist).toEqual([
      "timer_idle",
      "break_start",
    ]);
  });

  it("does not let a slow first load undo a change", async () => {
    let answer = (_settings: Settings) => {};
    vi.mocked(invokeOr).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) as never,
    );
    const { result } = renderHook(() => useSettings());
    await waitFor(() => expect(invokeOr).toHaveBeenCalled());
    act(() => windows.tell({ payload: settings({ uiTheme: "dusk" }) }));
    await act(async () => answer(settings({ uiTheme: "sunrise" })));
    expect(result.current.settings.uiTheme).toBe("dusk");
  });
});
