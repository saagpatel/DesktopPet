import { useCallback, useEffect, useState } from "react";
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

  // The events come in the order in which the changes were saved. An answer to a
  // request can come late and be older than what is on the screen, so it never
  // decides what is shown.
  useEffect(() => {
    let cancelled = false;
    let changed = false;
    let unlisten = () => {};
    void listenSafe<Settings>(EVENT_SETTINGS_CHANGED, (event) => {
      changed = true;
      setSettings(event.payload);
    }).then(async (fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlisten = fn;
      const saved = await invokeOr<Settings>(
        "get_settings",
        undefined,
        defaultSettings,
      );
      if (!cancelled && !changed) setSettings(saved);
    });

    return () => {
      cancelled = true;
      unlisten();
    };
  }, []);

  const updateSettings = useCallback(async (patch: SettingsPatch) => {
    await invokeMaybe<Settings>("update_settings", { patch });
  }, []);

  return { settings, updateSettings };
}
