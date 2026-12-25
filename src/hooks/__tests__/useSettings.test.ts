import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { invokeMaybe, invokeOr, listenSafe } from "../../lib/tauri";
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
  alwaysCalm: false,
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
  tell: () => {},
}));

vi.mock("../../lib/tauri", () => ({
  invokeMaybe: vi.fn(async (_command: string, args: { patch: object }) => {
    app.saved = { ...(app.saved as object), ...args.patch };
    app.tell();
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
    vi.mocked(invokeOr).mockImplementation((async () => app.saved) as never);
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
  // One read at once, and one when the panel hears of changes.
  const loaded = () => waitFor(() => expect(invokeOr).toHaveBeenCalledTimes(2));

  /** Reads that are answered when the test says so, with what was saved when they
   * began. */
  function slowReads() {
    const answers: (() => Promise<void>)[] = [];
    vi.mocked(invokeOr).mockImplementation((() => {
      const saved = app.saved as Settings;
      return new Promise<Settings>((resolve) => {
        answers.push(() => act(async () => resolve(saved)));
      });
    }) as never);
    return answers;
  }
  const save = (changes: Partial<Settings>) => {
    app.saved = { ...(app.saved as Settings), ...changes };
  };
  const both = { notificationWhitelist: ["timer_idle", "break_start"] };

  it("keeps both choices when the older answers come last", async () => {
    const { result } = renderHook(() => useSettings());
    await loaded();
    const answers = slowReads();
    save({ notificationWhitelist: ["timer_idle"] });
    act(() => app.tell());
    save(both);
    act(() => app.tell());
    await answers[1]();
    await answers[0]();
    expect(result.current.settings).toEqual(settings(both));
  });

  it("keeps both choices when one event is late and one is lost", async () => {
    const { result } = renderHook(() => useSettings());
    await loaded();
    const answers = slowReads();
    const tell = app.tell;
    app.tell = () => {};
    await act(async () => {
      void result.current.updateSettings({ soundsEnabled: true });
      void result.current.updateSettings({ soundVolume: 0.2 });
    });
    expect(answers).toHaveLength(2);
    // The event of the first change, while the read after the second is on its way.
    act(() => tell());
    for (const answer of answers) await answer();
    expect(answers).toHaveLength(3);
    expect(result.current.settings).toEqual(
      settings({ soundsEnabled: true, soundVolume: 0.2 }),
    );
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

  it("does not let a slow first load undo a change", async () => {
    const answers = slowReads();
    const { result } = renderHook(() => useSettings());
    await loaded();
    save({ uiTheme: "dusk" });
    act(() => app.tell());
    await answers[2]();
    await answers[1]();
    await answers[0]();
    expect(result.current.settings.uiTheme).toBe("dusk");
  });

  it("loads the saved settings before it can hear of changes", async () => {
    vi.mocked(listenSafe).mockReturnValueOnce(new Promise(() => {}));
    save({ uiTheme: "dusk" });
    const { result } = renderHook(() => useSettings());
    await waitFor(() => expect(result.current.settings.uiTheme).toBe("dusk"));
  });

  it("shows a change that came before it could hear of changes", async () => {
    let hear = (_stop: () => void) => {};
    vi.mocked(listenSafe).mockReturnValueOnce(
      new Promise((resolve) => (hear = resolve)),
    );
    const { result } = renderHook(() => useSettings());
    await waitFor(() => expect(invokeOr).toHaveBeenCalled());
    save({ uiTheme: "dusk" });
    await act(async () => hear(() => {}));
    expect(result.current.settings.uiTheme).toBe("dusk");
  });

  it("stops listening, also when the panel goes first", async () => {
    let hear = (_stop: () => void) => {};
    vi.mocked(listenSafe).mockReturnValueOnce(
      new Promise((resolve) => (hear = resolve)),
    );
    const stop = vi.fn();
    renderHook(() => useSettings()).unmount();
    await act(async () => hear(stop));
    expect(stop).toHaveBeenCalledOnce();
  });

  it("shows each step while newer reads are on their way", async () => {
    const { result } = renderHook(() => useSettings());
    await loaded();
    const answers = slowReads();
    for (const soundVolume of [0.1, 0.2, 0.3]) {
      save({ soundVolume });
      act(() => app.tell());
    }
    await answers[0]();
    expect(result.current.settings.soundVolume).toBe(0.1);
    await answers[1]();
    expect(result.current.settings.soundVolume).toBe(0.2);
  });

  it("keeps a good read when a newer one fails", async () => {
    const { result } = renderHook(() => useSettings());
    await loaded();
    const answers = slowReads();
    save({ soundsEnabled: true });
    act(() => app.tell());
    vi.mocked(invokeOr).mockImplementation((async () => null) as never);
    await act(async () => app.tell());
    await answers[0]();
    expect(result.current.settings.soundsEnabled).toBe(true);
  });

  it("tries a failed read once more, and then keeps what is shown", async () => {
    const { result } = renderHook(() => useSettings());
    await loaded();
    save({ soundsEnabled: true });
    vi.mocked(invokeOr).mockResolvedValueOnce(null);
    await act(async () => app.tell());
    expect(result.current.settings.soundsEnabled).toBe(true);

    save({ soundsEnabled: false });
    vi.mocked(invokeOr).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    await act(async () => app.tell());
    expect(result.current.settings.soundsEnabled).toBe(true);
  });

  it("counts a second try as a read that began later", async () => {
    const { result } = renderHook(() => useSettings());
    await loaded();
    let fail = () => {};
    vi.mocked(invokeOr).mockImplementationOnce(
      (() => new Promise((resolve) => (fail = () => resolve(null)))) as never,
    );
    act(() => app.tell());
    const answers = slowReads();
    act(() => app.tell());
    // Saved after the second read began, and its event is lost.
    save({ soundsEnabled: true });
    await act(async () => fail());
    expect(answers).toHaveLength(2);
    await answers[1]();
    await answers[0]();
    expect(result.current.settings.soundsEnabled).toBe(true);
  });

  it("keeps what is shown when a change is refused", async () => {
    const { result } = renderHook(() => useSettings());
    await loaded();
    vi.mocked(invokeMaybe).mockResolvedValueOnce(null);
    await act(() => result.current.updateSettings({ soundVolume: 0.1 }));
    expect(result.current.settings).toEqual(start);
  });
});
