import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { invokeMaybe, invokeOr } from "../../lib/tauri";
import type { Settings } from "../../store/types";
import { useSettings } from "../useSettings";

const start = {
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
} satisfies Settings;

// Like the app: a change is saved, every window hears of it, then comes the answer.
const app = vi.hoisted(() => ({
  saved: {} as unknown,
  tell: (_event: { payload: unknown }) => {},
}));

vi.mock("../../lib/tauri", () => ({
  invokeMaybe: vi.fn(async (_command: string, args: { patch: object }) => {
    app.saved = { ...(app.saved as object), ...args.patch };
    app.tell({ payload: app.saved });
    return app.saved;
  }),
  invokeOr: vi.fn(async () => app.saved),
  listenSafe: vi.fn(async (_event: string, handler: typeof app.tell) => {
    app.tell = handler;
    return () => {};
  }),
}));

describe("useSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    app.saved = start;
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

  const settings = (changes: Partial<Settings>): Settings => ({
    ...start,
    ...changes,
  });
  const loaded = () => waitFor(() => expect(invokeOr).toHaveBeenCalled());

  it("keeps both choices when the older answer comes last", async () => {
    const answers: ((settings: Settings) => void)[] = [];
    const wait = () =>
      new Promise<Settings>((resolve) => void answers.push(resolve));
    vi.mocked(invokeMaybe)
      .mockImplementationOnce(wait)
      .mockImplementationOnce(wait);
    const { result } = renderHook(() => useSettings());
    await loaded();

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
      app.tell({ payload: first });
      app.tell({ payload: both });
      app.saved = both;
      answers[1](both);
    });
    await act(async () => answers[0](first));

    expect(result.current.settings).toEqual(both);
  });

  it("shows a saved change when no event comes", async () => {
    const { result } = renderHook(() => useSettings());
    await loaded();
    app.tell = () => {};
    await act(() => result.current.updateSettings({ soundsEnabled: true }));
    expect(result.current.settings.soundsEnabled).toBe(true);
    await act(() => result.current.updateSettings({ soundsEnabled: false }));
    expect(result.current.settings.soundsEnabled).toBe(false);
  });

  it("does not let a slow read undo a change", async () => {
    let answer = (_settings: Settings) => {};
    const slow = () =>
      new Promise<Settings>((resolve) => (answer = resolve)) as Promise<never>;
    // The first load, and then the read after a change.
    vi.mocked(invokeOr).mockImplementationOnce(slow);
    const { result } = renderHook(() => useSettings());
    await loaded();
    act(() => app.tell({ payload: settings({ uiTheme: "dusk" }) }));
    await act(async () => answer(start));
    expect(result.current.settings.uiTheme).toBe("dusk");

    vi.mocked(invokeOr).mockImplementationOnce(slow);
    await act(async () => {
      void result.current.updateSettings({ soundVolume: 0.2 });
    });
    const old = settings({ soundVolume: 0.2 });
    act(() => app.tell({ payload: settings({ soundVolume: 0.9 }) }));
    await act(async () => answer(old));
    expect(result.current.settings.soundVolume).toBe(0.9);
  });

  it("keeps what is shown when a change is refused", async () => {
    const { result } = renderHook(() => useSettings());
    await loaded();
    vi.mocked(invokeMaybe).mockResolvedValueOnce(null);
    await act(() => result.current.updateSettings({ soundVolume: 0.1 }));
    expect(result.current.settings).toEqual(start);
  });
});
