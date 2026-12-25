import { useEffect } from "react";
import { invokeMaybe } from "../lib/tauri";
import type { PetState, TimerRuntimeState } from "../store/types";

/** How long a meal, a nap or a pat shows before the pet is itself again. */
export const MOMENT_MS = 6_000;

/** What the pet does for as long as the timer is in a phase. A finished
 * session has none: the timer itself goes on to the break. */
const LASTING: Partial<
  Record<TimerRuntimeState["phase"], PetState["animationState"]>
> = { idle: "idle", work: "working", break: "break" };

/**
 * Ends a passing state. Care actions set one and nothing takes it back, so
 * after a moment the pet returns to what the timer is doing. A clock decides,
 * not the end of an animation: a pet that holds still has none.
 */
export function useSettle(pet: PetState): void {
  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      const runtime = await invokeMaybe<TimerRuntimeState>("get_timer_runtime");
      const lasting = runtime && LASTING[runtime.phase];
      if (!current || !lasting || lasting === pet.animationState) return;
      // Saved, so that a later change of outfit does not bring the meal back.
      void invokeMaybe<PetState>("set_pet_animation", { animation: lasting });
    }, MOMENT_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [pet]);
}
