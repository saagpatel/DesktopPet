import { useCallback, useEffect, useRef, useState } from "react";
import { EVENT_TIMER_RUNTIME_CHANGED } from "../../lib/events";
import { readLocalStorage, writeLocalStorage } from "../../lib/safeStorage";
import { invokeMaybe, listenSafe } from "../../lib/tauri";
import type { DamagedData } from "../../store/types";

/** The kept files the person has already been told about. */
const SEEN = "desktop-pet-seen-damaged-files";

const ENTRY_NAMES: Record<string, string> = {
  pet: "pet",
  coins: "coins",
  tasks: "tasks",
  goals: "daily goals",
  break_events: "breaks",
  sessions: "focus sessions",
  settings: "settings",
  timer_runtime: "timer",
  user_progress: "level and streak",
  daily_summaries: "daily stats",
  customization_loadouts: "saved looks",
  pet_events: "pet events",
  achievement_state: "achievements",
};

function namesOf(entries: string[]) {
  // The other entries all belong to quests.
  const names = entries.map((entry) => ENTRY_NAMES[entry] ?? "quests");
  return [...new Set(names)].join(", ");
}

function FilePath({ path }: { path: string }) {
  return <p className="select-text break-all font-mono">{path}</p>;
}

/** Says which saved data the app could not read, where it is and what to do. */
export function DamagedDataNotice() {
  const [data, setData] = useState<DamagedData | null>(null);
  const [seen, setSeen] = useState(() => readLocalStorage(SEEN) ?? "");
  // Only until the app is started again, because the damage is still there.
  const [hidden, setHidden] = useState<string[]>([]);
  const region = useRef<HTMLDivElement>(null);

  const ask = useCallback(async () => {
    const answer = await invokeMaybe<DamagedData>("get_damaged_data");
    if (answer) setData(answer);
  }, []);

  useEffect(() => {
    void ask();
    window.addEventListener("focus", ask);
    return () => window.removeEventListener("focus", ask);
  }, [ask]);

  // A damaged timer is never saved. When one is, a reset has repaired it.
  const timerDamaged = data?.entries.includes("timer_runtime") ?? false;
  useEffect(() => {
    if (!timerDamaged) return;
    const listening = listenSafe(EVENT_TIMER_RUNTIME_CHANGED, ask);
    return () => void listening.then((stop) => stop());
  }, [ask, timerDamaged]);

  const kept = (data?.kept ?? []).filter(
    (path) => !seen.split("\n").includes(path),
  );
  const entries = data?.entries ?? [];
  const showEntries = entries.some((entry) => !hidden.includes(entry));

  const dismiss = () => {
    const paths = (data?.kept ?? []).join("\n");
    writeLocalStorage(SEEN, paths);
    setSeen(paths);
    setHidden(entries);
    // The button is gone now, and the keyboard goes on from here.
    region.current?.focus();
  };

  // The region is always there, so that a screen reader notices the text arriving.
  return (
    <div role="alert" ref={region} tabIndex={-1} className="outline-none">
      {data && (kept.length > 0 || showEntries) && (
        <div
          className="mb-4 p-3 flex flex-col gap-2 rounded-lg border text-xs"
          style={{
            backgroundColor: "var(--accent-soft)",
            borderColor: "var(--accent-color)",
            color: "var(--text-color)",
          }}
        >
          {kept.length > 0 && (
            <>
              <p className="text-sm font-semibold">
                Your saved data was damaged
              </p>
              <p>
                The app could not read it and started fresh. Nothing was thrown
                away. The damaged data is here:
              </p>
              {kept.map((path) => (
                <FilePath key={path} path={path} />
              ))}
              <p>If you have a backup, you can import it in Settings.</p>
            </>
          )}
          {showEntries && (
            <>
              <p className="text-sm font-semibold">
                Some saved data cannot be read
              </p>
              <p>
                This is about: {namesOf(entries)}. The app leaves it as it is
                and shows starting values. Changes to it are not saved, and
                finished sessions may not count.
              </p>
              {timerDamaged && (
                <p>
                  A running timer is lost when the app ends. To repair the
                  timer, start it and press Reset.
                </p>
              )}
              <p>
                To repair everything, import a backup or reset the app in
                Settings. Both replace all of your data, so copy this file
                first:
              </p>
              <FilePath path={data.file} />
            </>
          )}
          <button
            type="button"
            onClick={dismiss}
            className="self-start px-3 py-1.5 rounded-lg border font-medium"
            style={{
              backgroundColor: "var(--card-bg)",
              borderColor: "var(--accent-color)",
            }}
          >
            Got it
          </button>
        </div>
      )}
    </div>
  );
}
