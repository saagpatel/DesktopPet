import { useEffect, useState, useCallback, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  EVENT_PET_STATE_CHANGED,
  EVENT_SETTINGS_CHANGED,
} from "../../lib/events";
import { repairPetWindowPosition } from "../../lib/petWindow";
import { invokeMaybe, startDraggingSafe } from "../../lib/tauri";
import { defaultPet } from "../../hooks/usePet";
import { useSaved } from "../../hooks/useSaved";
import { useSettle } from "../../hooks/useSettle";
import { knownAccessories } from "../../pets/accessoryBehavior";
import { composePetBehavior } from "../../pets/behaviorComposer";
import { getSpeciesPackById } from "../../pets/species";
import type { PetState, Settings } from "../../store/types";
import { PetCharacter } from "./PetCharacter";

const startSettings: Pick<
  Settings,
  "animationBudget" | "focusModeEnabled" | "quietModeEnabled"
> = {
  animationBudget: "medium",
  focusModeEnabled: false,
  quietModeEnabled: true,
};

export function PetOverlay() {
  const [pet, readPet] = useSaved(
    "get_pet_state",
    EVENT_PET_STATE_CHANGED,
    defaultPet,
  );
  const [settings] = useSaved(
    "get_settings",
    EVENT_SETTINGS_CHANGED,
    startSettings,
  );
  const [animOverride, setAnimOverride] = useState<
    PetState["animationState"] | null
  >(null);
  const clickTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moveRepairTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const lastInteractionAtRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let unlisten = () => {};

    const scheduleRepair = () => {
      if (moveRepairTimeoutRef.current) {
        clearTimeout(moveRepairTimeoutRef.current);
      }
      // Clamp after drag settles so edge drags still feel natural.
      moveRepairTimeoutRef.current = setTimeout(() => {
        void repairPetWindowPosition(currentWindow);
      }, 180);
    };

    const currentWindow = getCurrentWindow();
    void repairPetWindowPosition(currentWindow);

    currentWindow
      .onMoved(() => {
        scheduleRepair();
      })
      .then((fn) => {
        if (cancelled) {
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch((error) => {
        console.warn("[petWindow:onMoved]", error);
      });

    return () => {
      cancelled = true;
      unlisten();
      if (moveRepairTimeoutRef.current) {
        clearTimeout(moveRepairTimeoutRef.current);
      }
    };
  }, []);

  useSettle(pet, readPet);

  const species = getSpeciesPackById(pet.speciesId);
  const accessories = knownAccessories(pet.accessories);
  const composedBehavior = composePetBehavior({
    species,
    accessories,
    lastInteraction: pet.lastInteraction,
    animationState: animOverride ?? pet.animationState,
    animationBudget: settings.animationBudget,
    quietModeEnabled: settings.quietModeEnabled,
    focusModeEnabled: settings.focusModeEnabled,
  });

  const handleClick = useCallback(() => {
    setAnimOverride("clicked");
    if (clickTimeoutRef.current) {
      clearTimeout(clickTimeoutRef.current);
    }
    clickTimeoutRef.current = setTimeout(() => setAnimOverride(null), 400);
    const now = Date.now();
    if (
      now - lastInteractionAtRef.current <
      composedBehavior.interactionCooldownMs
    ) {
      return;
    }
    lastInteractionAtRef.current = now;
    void invokeMaybe<PetState>("pet_interact", { action: "pet" }).then(
      (saved) => saved && readPet(),
    );
  }, [readPet, composedBehavior.interactionCooldownMs]);

  const handleDrag = useCallback(() => {
    startDraggingSafe();
  }, []);

  useEffect(
    () => () => {
      if (clickTimeoutRef.current) {
        clearTimeout(clickTimeoutRef.current);
      }
      if (moveRepairTimeoutRef.current) {
        clearTimeout(moveRepairTimeoutRef.current);
      }
    },
    [],
  );

  const animClass = `anim-${composedBehavior.animationState}`;
  const budgetClass = `anim-budget-${settings.animationBudget}`;
  const skinClass =
    pet.skin === "neon"
      ? "saturate-150 brightness-110"
      : pet.skin === "pixel"
        ? "contrast-125"
        : pet.skin === "plush"
          ? "brightness-95 saturate-75"
          : "";

  return (
    <div
      className="w-full h-full flex items-center justify-center cursor-grab active:cursor-grabbing"
      onClick={handleClick}
      onMouseDown={handleDrag}
    >
      <div
        className={`${animClass} ${budgetClass} ${skinClass} ${composedBehavior.speciesIntensityClass} ${composedBehavior.shouldDim ? "chill-dim" : ""}`}
      >
        <div className={composedBehavior.postureClass}>
          <div className={composedBehavior.accessoryClasses}>
            <PetCharacter
              stage={pet.currentStage}
              accessories={accessories}
              speciesId={pet.speciesId}
              speciesMotionClass={composedBehavior.speciesMotionClass}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
