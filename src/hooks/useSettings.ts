import { useCallback, useEffect, useRef, useState } from "react";
import { EVENT_SETTINGS_CHANGED } from "../lib/events";
import { invokeMaybe, invokeOr, listenSafe } from "../lib/tauri";
import type { Settings, SettingsPatch } from "../store/types";

const defaultSettings: Settings = {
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

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(defaultSettings);

  // What is shown comes only from reads of the saved settings, and a read never
  // replaces one that began after it. Events and answers can be late or missing, so
  // they only say when to read again.
  const begunReads = useRef(0);
  const shownRead = useRef(0);

  const refresh = useCallback(async () => {
    const read = async () => {
      const mine = ++begunReads.current;
      const saved = await invokeOr<Settings | null>(
        "get_settings",
        undefined,
        null,
      );
      if (saved && mine > shownRead.current) {
        shownRead.current = mine;
        setSettings(saved);
      }
      return saved !== null;
    };
    if (!(await read())) await read();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unlisten = () => {};
    void refresh();
    void listenSafe(EVENT_SETTINGS_CHANGED, () => void refresh()).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlisten = fn;
      // What changed before the panel listened.
      void refresh();
    });

    return () => {
      cancelled = true;
      unlisten();
    };
  }, [refresh]);

  const updateSettings = useCallback(
    async (patch: SettingsPatch) => {
      const saved = await invokeMaybe<Settings>("update_settings", { patch });
      if (saved) await refresh();
    },
    [refresh],
  );

  return { settings, updateSettings };
}
