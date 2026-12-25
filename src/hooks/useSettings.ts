import { useCallback } from "react";
import { EVENT_SETTINGS_CHANGED } from "../lib/events";
import { invokeMaybe } from "../lib/tauri";
import type { Settings, SettingsPatch } from "../store/types";
import { useSaved } from "./useSaved";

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
  alwaysCalm: false,
  animationBudget: "medium",
  enabledSeasonalPacks: [],
  validatedSpeciesPacks: ["penguin"],
  uiTheme: "sunrise",
  petSkin: "classic",
  petScene: "meadow",
};

export function useSettings() {
  const [settings, refresh] = useSaved(
    "get_settings",
    EVENT_SETTINGS_CHANGED,
    defaultSettings,
  );

  const updateSettings = useCallback(
    async (patch: SettingsPatch) => {
      const saved = await invokeMaybe<Settings>("update_settings", { patch });
      if (saved) await refresh();
    },
    [refresh],
  );

  return { settings, refresh, updateSettings };
}
