import { describe, expect, it } from "vitest";
import { composePetBehavior } from "../behaviorComposer";
import { getSpeciesPackById } from "../species";

describe("behavior composer", () => {
  it("clamps lively motion to subtle on low animation budget", () => {
    const result = composePetBehavior({
      species: getSpeciesPackById("corgi"),
      accessories: ["party_hat", "bow_tie"],
      lastInteraction: null,
      animationState: "idle",
      animationBudget: "low",
      quietModeEnabled: false,
      focusModeEnabled: false,
    });

    expect(result.motionLevel).toBe(1);
    expect(result.speciesIntensityClass).toBe("species-intensity-subtle");
    expect(result.accessoryClasses).not.toContain("behavior-partyhat");
  });

  it("uses chill clamp precedence over accessory modifiers", () => {
    const result = composePetBehavior({
      species: getSpeciesPackById("corgi"),
      accessories: ["party_hat", "bow_tie", "sunglasses"],
      lastInteraction: null,
      animationState: "working",
      animationBudget: "high",
      quietModeEnabled: false,
      focusModeEnabled: true,
    });

    expect(result.shouldChill).toBe(true);
    expect(result.motionLevel).toBe(1);
    expect(result.animationState).toBe("idle");
    expect(result.accessoryClasses).toContain("behavior-sunglasses");
    expect(result.accessoryClasses).not.toContain("behavior-partyhat");
  });

  it("preserves evolving animation while chilled", () => {
    const result = composePetBehavior({
      species: getSpeciesPackById("cat"),
      accessories: [],
      lastInteraction: null,
      animationState: "evolving",
      animationBudget: "medium",
      quietModeEnabled: true,
      focusModeEnabled: true,
    });
    expect(result.animationState).toBe("evolving");
    expect(result.postureClass).toBe("species-posture-curl");
  });

  it("focus mode alone changes how every animal looks and moves", () => {
    for (const id of ["penguin", "cat", "corgi", "axolotl"]) {
      const compose = (focusModeEnabled: boolean) =>
        composePetBehavior({
          species: getSpeciesPackById(id),
          accessories: ["party_hat"],
          lastInteraction: null,
          animationState: "working",
          animationBudget: "high",
          quietModeEnabled: false,
          focusModeEnabled,
        });
      const [off, on] = [compose(false), compose(true)];
      expect([off.animationState, off.shouldDim]).toEqual(["working", false]);
      expect([on.animationState, on.shouldDim]).toEqual(["idle", true]);
      expect(on.postureClass).not.toBe("");
      expect(on.motionLevel).toBeLessThanOrEqual(1);
    }
  });

  it("quiet mode calms motion without forcing idle state", () => {
    const result = composePetBehavior({
      species: getSpeciesPackById("penguin"),
      accessories: ["party_hat"],
      lastInteraction: null,
      animationState: "working",
      animationBudget: "medium",
      quietModeEnabled: true,
      focusModeEnabled: false,
    });
    expect(result.shouldChill).toBe(true);
    expect(result.animationState).toBe("working");
    expect(result.motionLevel).toBeLessThanOrEqual(1);
  });

  it("calculates interaction cooldown from species profile and budget", () => {
    const result = composePetBehavior({
      species: getSpeciesPackById("axolotl"),
      accessories: [],
      lastInteraction: null,
      animationState: "idle",
      animationBudget: "high",
      quietModeEnabled: false,
      focusModeEnabled: false,
    });
    expect(result.interactionCooldownMs).toBeLessThan(700);
  });

  it("adds a subtle quest accent class after quest completion", () => {
    const result = composePetBehavior({
      species: getSpeciesPackById("corgi"),
      accessories: ["scarf"],
      lastInteraction: "quest_complete",
      animationState: "idle",
      animationBudget: "medium",
      quietModeEnabled: false,
      focusModeEnabled: false,
    });

    expect(result.accessoryClasses).toContain("quest-accent-scarf");
  });
});
