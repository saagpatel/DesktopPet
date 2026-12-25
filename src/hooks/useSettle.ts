import { useEffect } from "react";
import { invokeQuiet } from "../lib/tauri";
import type { PetState } from "../store/types";

/** How long a meal, a nap or a pat shows before the pet is itself again. */
export const MOMENT_MS = 6_000;

/**
 * Ends a passing pose. Care actions set one and nothing takes it back, so after
 * a moment the pet returns to what the timer is doing. A clock decides, not the
 * end of an animation: a pet that holds still has none.
 *
 * The moment belongs to one pose, so a new outfit does not make it longer. This
 * window may be behind, so it only names the pose it has shown long enough. The
 * backend decides whether that one is still there and what comes next.
 */
export function useSettle({
  animationState,
  poseId,
}: Pick<PetState, "animationState" | "poseId">): void {
  useEffect(() => {
    const timer = setTimeout(
      () => invokeQuiet("settle_pet", { poseId }),
      MOMENT_MS,
    );
    return () => clearTimeout(timer);
    // Poses saved by an older version all have the same empty id.
  }, [animationState, poseId]);
}
