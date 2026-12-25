import { useEffect, useState, useCallback, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  EVENT_PET_STATE_CHANGED,
  EVENT_SETTINGS_CHANGED,
} from "../../lib/events";
import { repairPetWindowPosition } from "../../lib/petWindow";
import { invokeMaybe, invokeOr, listenSafe } from "../../lib/tauri";
import { useCalm } from "../../hooks/useCalm";
import { useCarry } from "../../hooks/useCarry";
import { useSettle } from "../../hooks/useSettle";
import { useSwing } from "../../hooks/useSwing";
import { knownAccessories } from "../../pets/accessoryBehavior";
import { composePetBehavior } from "../../pets/behaviorComposer";
import { calmMood, type CalmMood } from "../../pets/calmPoses";
import { getSpeciesPackById } from "../../pets/species";
import type { PetState, Settings } from "../../store/types";
import { PetCharacter } from "./PetCharacter";

const CALM_PAT_MS = 1200;

export function PetOverlay() {
  const [pet, setPet] = useState<PetState>({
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
  });
  const [settings, setSettings] = useState<
    Pick<
      Settings,
      "alwaysCalm" | "animationBudget" | "focusModeEnabled" | "quietModeEnabled"
    >
  >({
    alwaysCalm: false,
    animationBudget: "medium",
    focusModeEnabled: false,
    quietModeEnabled: true,
  });
  const [animOverride, setAnimOverride] = useState<
    PetState["animationState"] | null
  >(null);
  const clickTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moveRepairTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const heldRef = useRef(false);
  const lastInteractionAtRef = useRef(0);
  const shownPoseRef = useRef("");
  // Its own flag, not a stronger focus mode: focus turns every mood into idle,
  // and a still pet needs its mood to say anything at all.
  const calm = useCalm(settings.alwaysCalm);
  const calmRef = useRef(calm);
  useEffect(() => {
    calmRef.current = calm;
  }, [calm]);

  const showPat = useCallback(() => {
    setAnimOverride("clicked");
    if (clickTimeoutRef.current) {
      clearTimeout(clickTimeoutRef.current);
    }
    // Moving, it wiggles. Still, only its eyes answer, so it gets longer to be seen.
    clickTimeoutRef.current = setTimeout(
      () => setAnimOverride(null),
      calmRef.current ? CALM_PAT_MS : 400,
    );
  }, []);

  useEffect(() => {
    let changed = false;
    invokeOr<PetState>("get_pet_state", undefined, {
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
    }).then((loaded) => {
      // A change that came in meanwhile is newer than this answer.
      if (changed) return;
      shownPoseRef.current = loaded.poseId;
      setPet(loaded);
    });

    let cancelled = false;
    let unlisten = () => {};
    listenSafe<PetState>(EVENT_PET_STATE_CHANGED, (event) => {
      changed = true;
      const next = event.payload;
      // A pat from the panel arrives only here. The same pose can arrive twice.
      if (
        next.animationState === "clicked" &&
        next.poseId !== shownPoseRef.current
      ) {
        showPat();
      }
      shownPoseRef.current = next.poseId;
      setPet(next);
    }).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlisten = fn;
    });

    return () => {
      cancelled = true;
      unlisten();
    };
  }, [showPat]);

  useEffect(() => {
    invokeOr<Settings>("get_settings", undefined, {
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
    }).then((loaded) =>
      setSettings({
        alwaysCalm: loaded.alwaysCalm,
        animationBudget: loaded.animationBudget,
        focusModeEnabled: loaded.focusModeEnabled,
        quietModeEnabled: loaded.quietModeEnabled,
      }),
    );

    let cancelled = false;
    let unlisten = () => {};
    listenSafe<Settings>(EVENT_SETTINGS_CHANGED, (event) => {
      setSettings({
        alwaysCalm: event.payload.alwaysCalm,
        animationBudget: event.payload.animationBudget,
        focusModeEnabled: event.payload.focusModeEnabled,
        quietModeEnabled: event.payload.quietModeEnabled,
      });
    }).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlisten = fn;
    });

    return () => {
      cancelled = true;
      unlisten();
    };
  }, []);

  const repairSoon = useCallback(() => {
    if (moveRepairTimeoutRef.current) {
      clearTimeout(moveRepairTimeoutRef.current);
    }
    moveRepairTimeoutRef.current = setTimeout(() => {
      // In the hand it may go past the edge. It comes back when it is let go.
      const free = () => !heldRef.current;
      if (free()) void repairPetWindowPosition(getCurrentWindow(), free);
    }, 180);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unlisten = () => {};

    const currentWindow = getCurrentWindow();
    void repairPetWindowPosition(currentWindow);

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
  }, [repairSoon]);

  useSettle(pet);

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
    void invokeMaybe<PetState>("pet_interact", { action: "pet" });
  }, [showPat, composedBehavior.interactionCooldownMs]);

  // Lifting always works; the swing is for moods that allow movement.
  const swing = useSwing(!calm && !settings.focusModeEnabled);
  const carry = useCarry({
    onLift: ({ x, y }) => {
      heldRef.current = true;
      swing.grab(x, y);
    },
    onMove: ({ x, y }) => swing.carry(x, y),
    onDrop: () => {
      heldRef.current = false;
      swing.release();
      repairSoon();
    },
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
