import { useEffect, useState, useCallback, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  EVENT_PET_STATE_CHANGED,
  EVENT_SETTINGS_CHANGED,
} from "../../lib/events";
import { repairPetWindowPosition } from "../../lib/petWindow";
import { invokeMaybe } from "../../lib/tauri";
import { useCalm } from "../../hooks/useCalm";
import { useCarry } from "../../hooks/useCarry";
import { defaultPet } from "../../hooks/usePet";
import { useSaved } from "../../hooks/useSaved";
import { useSettle } from "../../hooks/useSettle";
import { useSwing } from "../../hooks/useSwing";
import { knownAccessories } from "../../pets/accessoryBehavior";
import { composePetBehavior } from "../../pets/behaviorComposer";
import { calmMood, type CalmMood } from "../../pets/calmPoses";
import { getSpeciesPackById } from "../../pets/species";
import type { PetState, Settings } from "../../store/types";
import { PetCharacter } from "./PetCharacter";

const CALM_PAT_MS = 1200;

const startSettings: Pick<
  Settings,
  "alwaysCalm" | "animationBudget" | "focusModeEnabled" | "quietModeEnabled"
> = {
  // Still until the saved settings are read: who chose calm sees no hop at the start.
  alwaysCalm: true,
  animationBudget: "medium",
  focusModeEnabled: false,
  quietModeEnabled: true,
};

export function PetOverlay() {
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
  /** From the press on: the hand decides where the window is. */
  const heldRef = useRef(false);
  const lastInteractionAtRef = useRef(0);
  // Its own flag, not a stronger focus mode: focus turns every mood into idle,
  // and a still pet needs its mood to say anything at all.
  const calm = useCalm(settings.alwaysCalm);

  const showPat = useCallback(() => {
    setAnimOverride("clicked");
    if (clickTimeoutRef.current) {
      clearTimeout(clickTimeoutRef.current);
    }
    // Moving, it wiggles. Still, only its eyes answer, so it gets longer to be seen.
    clickTimeoutRef.current = setTimeout(
      () => setAnimOverride(null),
      calm ? CALM_PAT_MS : 400,
    );
  }, [calm]);

  const shownPoseRef = useRef("");
  const [pet, readPet] = useSaved(
    "get_pet_state",
    EVENT_PET_STATE_CHANGED,
    defaultPet,
    ({ animationState, poseId }) => {
      // The smile for a pat from the panel. The same pose can be told twice.
      if (animationState === "clicked" && poseId !== shownPoseRef.current) {
        showPat();
      }
      shownPoseRef.current = poseId;
    },
  );
  useEffect(() => {
    shownPoseRef.current = pet.poseId;
  }, [pet.poseId]);

  const isFree = useCallback(() => !heldRef.current, []);
  const repairSoon = useCallback(() => {
    if (moveRepairTimeoutRef.current) {
      clearTimeout(moveRepairTimeoutRef.current);
    }
    moveRepairTimeoutRef.current = setTimeout(() => {
      // In the hand it may go past the edge. It comes back when it is let go.
      if (isFree()) void repairPetWindowPosition(getCurrentWindow(), isFree);
    }, 180);
  }, [isFree]);

  useEffect(() => {
    let cancelled = false;
    let unlisten = () => {};

    const currentWindow = getCurrentWindow();
    void repairPetWindowPosition(currentWindow, isFree);

    currentWindow
      .onMoved(() => {
        repairSoon();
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
  }, [isFree, repairSoon]);

  useSettle(pet, readPet);

  const species = getSpeciesPackById(pet.speciesId);
  const accessories = knownAccessories(pet.accessories);
  const moodRef = useRef<CalmMood>("idle");
  const mood = calmMood(pet.animationState, moodRef.current);
  useEffect(() => {
    moodRef.current = mood;
  }, [mood]);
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
    showPat();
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
  }, [showPat, readPet, composedBehavior.interactionCooldownMs]);

  // Lifting always works; the swing is for moods that allow movement.
  const swing = useSwing(!calm && !settings.focusModeEnabled);
  const carry = useCarry({
    onHold: (held) => {
      heldRef.current = held;
      if (held) return;
      swing.release();
      repairSoon();
    },
    onLift: ({ x, y }) => swing.grab(x, y),
    onMove: ({ x, y }) => swing.carry(x, y),
    onPat: handleClick,
  });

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
      className="w-full h-full flex items-center justify-center cursor-grab active:cursor-grabbing touch-none select-none"
      {...carry}
    >
      <div
        className={`pet-mover ${calm ? "" : `${animClass} ${budgetClass} ${composedBehavior.speciesIntensityClass}`} ${skinClass} ${composedBehavior.shouldDim ? "chill-dim" : ""}`}
      >
        <div className={calm ? "" : composedBehavior.postureClass}>
          <div className={calm ? "" : composedBehavior.accessoryClasses}>
            <PetCharacter
              stage={pet.currentStage}
              accessories={accessories}
              speciesId={pet.speciesId}
              speciesMotionClass={composedBehavior.speciesMotionClass}
              calmMood={calm ? mood : undefined}
              swingRef={swing.ref}
              patted={animOverride === "clicked"}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
