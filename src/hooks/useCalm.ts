import { useEffect, useState } from "react";
import { invokeMaybe } from "../lib/tauri";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const BATTERY_CHECK_MS = 60_000;

/** True while the pet should hold still: by choice, by the system's Reduce
 * Motion setting, or to spare a battery. */
export function useCalm(alwaysCalm: boolean): boolean {
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia?.(REDUCED_MOTION).matches ?? false,
  );
  // Not known counts as yes, so the pet moves only once the answer is no.
  const [onBattery, setOnBattery] = useState(true);

  useEffect(() => {
    const query = window.matchMedia?.(REDUCED_MOTION);
    if (!query) return;
    const follow = () => setReducedMotion(query.matches);
    follow();
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, []);

  // The battery only matters while nothing else keeps the pet still.
  const askBattery = !alwaysCalm && !reducedMotion;
  useEffect(() => {
    if (!askBattery) return;
    let cancelled = false;
    const check = async () => {
      const answer = await invokeMaybe<boolean>("is_on_battery");
      if (!cancelled) setOnBattery(answer === true);
    };
    void check();
    const timer = window.setInterval(() => void check(), BATTERY_CHECK_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      setOnBattery(true);
    };
  }, [askBattery]);

  return alwaysCalm || reducedMotion || onBattery;
}
