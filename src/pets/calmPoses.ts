import type { AnimationState } from "../lib/constants";

/** The moods a still pet can show. A pat is over too fast to be one. */
export type CalmMood = Exclude<AnimationState, "clicked">;

export type EyeShape = "open" | "lowered" | "closed" | "smiling" | "wide";
export type CalmProp = "laptop" | "mug" | "confetti" | "halo";

export interface CalmPose {
  /** Degrees; positive leans right. */
  tilt: number;
  /** Width and height, measured from the feet. */
  squash: [number, number];
  /** Drawing units off the ground, out of 200. */
  lift: number;
  eyes: EyeShape;
  prop?: CalmProp;
}

/** One still pose for each mood, shared by every animal and growth stage. */
export const CALM_POSES: Record<CalmMood, CalmPose> = {
  idle: { tilt: 0, squash: [1, 1], lift: 0, eyes: "open" },
  working: {
    tilt: 0,
    squash: [1.02, 0.97],
    lift: 0,
    eyes: "lowered",
    prop: "laptop",
  },
  break: {
    tilt: -7,
    squash: [1.05, 0.94],
    lift: 0,
    eyes: "closed",
    prop: "mug",
  },
  celebrating: {
    tilt: 6,
    squash: [0.95, 1.04],
    lift: 16,
    eyes: "smiling",
    prop: "confetti",
  },
  evolving: {
    tilt: 0,
    squash: [0.94, 0.96],
    lift: 12,
    eyes: "wide",
    prop: "halo",
  },
};

const isMood = (state: string): state is CalmMood =>
  Object.keys(CALM_POSES).includes(state);

/** The mood to hold: the pet's own, or the one before it was patted. A backup or
 * a saved file can hold any word, and one without a pose is a pet at rest. */
export function calmMood(state: string, before: CalmMood = "idle"): CalmMood {
  if (state === "clicked") return before;
  return isMood(state) ? state : "idle";
}
