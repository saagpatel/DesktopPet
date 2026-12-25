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

  // Counts events and reads. A read only counts while it is the newest of both, so
  // an answer that comes late never replaces something newer.
  const newest = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++newest.current;
    const saved = await invokeOr<Settings | null>(
      "get_settings",
      undefined,
      null,
    );
    if (saved && mine === newest.current) setSettings(saved);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unlisten = () => {};
    // These events come in the order in which the changes were saved.
    void listenSafe<Settings>(EVENT_SETTINGS_CHANGED, (event) => {
      newest.current += 1;
      setSettings(event.payload);
    }).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlisten = fn;
      void refresh();
    });

    return () => {
      cancelled = true;
      newest.current += 1;
      unlisten();
    };
  }, [refresh]);

  const updateSettings = useCallback(
    async (patch: SettingsPatch) => {
      const saved = await invokeMaybe<Settings>("update_settings", { patch });
      // The event has normally been here already. Without it, this shows the change.
      if (saved) await refresh();
    },
    [refresh],
  );

  return { settings, updateSettings };
}
