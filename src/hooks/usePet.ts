import { useCallback } from "react";
import { EVOLUTION_THRESHOLDS } from "../lib/constants";
import { EVENT_PET_STATE_CHANGED } from "../lib/events";
import { getSpeciesPackById } from "../pets/species";
import { invokeMaybe } from "../lib/tauri";
import type { PetState } from "../store/types";
import { useSaved } from "./useSaved";

export const defaultPet: PetState = {
  currentStage: 0,
  animationState: "idle",
  poseId: "",
  accessories: [],
  totalPomodoros: 0,
  speciesId: "penguin",
  evolutionThresholds: [0, 5, 15],
  mood: "content",
  energy: 80,
  hunger: 20,
  cleanliness: 80,
  affection: 50,
  personality: "balanced",
  evolutionPath: "undetermined",
  skin: "classic",
  scene: "meadow",
  lastInteraction: null,
  lastCareUpdateAt: new Date().toISOString(),
};

export function usePet() {
  const [pet, refresh] = useSaved(
    "get_pet_state",
    EVENT_PET_STATE_CHANGED,
    defaultPet,
  );

  const thresholds =
    pet.evolutionThresholds.length >= 3
      ? pet.evolutionThresholds
      : [0, EVOLUTION_THRESHOLDS.stage1, EVOLUTION_THRESHOLDS.stage2];

  const nextThreshold =
    pet.currentStage === 0
      ? thresholds[1]
      : pet.currentStage === 1
        ? thresholds[2]
        : null;

  const prevThreshold = pet.currentStage === 1 ? thresholds[1] : 0;

  const stageSpan = nextThreshold !== null ? nextThreshold - prevThreshold : 0;
  const stageProgress =
    nextThreshold !== null ? pet.totalPomodoros - prevThreshold : 0;

  const progressToNext = stageSpan > 0 ? stageProgress / stageSpan : 1;

  const species = getSpeciesPackById(pet.speciesId);
  const stageName =
    species.stageNames[Math.max(0, Math.min(2, pet.currentStage))];

  // The answer itself is not shown: a care action can complete a quest, and then
  // the answer is the pet from before the reward.
  const change = useCallback(
    async (command: string, args: Record<string, unknown>) => {
      const updated = await invokeMaybe<PetState>(command, args);
      if (updated) await refresh();
      return updated;
    },
    [refresh],
  );

  const interact = useCallback(
    (action: string) => change("pet_interact", { action }),
    [change],
  );

  const setCustomization = useCallback(
    (skin?: string, scene?: string) =>
      change("set_pet_customization", { skin, scene }),
    [change],
  );

  const setSpecies = useCallback(
    (speciesId: string, evolutionThresholds: number[]) =>
      change("set_pet_species", { speciesId, evolutionThresholds }),
    [change],
  );

  return {
    pet,
    refresh,
    species,
    stageName,
    progressToNext,
    stageProgress,
    stageSpan,
    interact,
    setCustomization,
    setSpecies,
  };
}
