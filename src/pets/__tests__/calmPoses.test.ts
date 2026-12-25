import { describe, expect, it } from "vitest";
import { CALM_POSES, calmMood } from "../calmPoses";
import { getSpeciesPackById, type StageEyes } from "../species";

const drawings = import.meta.glob<string>("../sprites/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});
const drawing = (animal: string, stage: number) =>
  drawings[`../sprites/${animal}-stage-${stage}.svg`];

/** The two white eyes really drawn in a sprite. */
function drawnEyes(animal: string, stage: number): Omit<StageEyes, "lid"> {
  const eyes = [
    ...drawing(animal, stage).matchAll(
      /<(?:circle|ellipse) [^>]*fill="#fff"[^>]*>/g,
    ),
  ]
    .map(([tag]) => {
      const read = (name: string) =>
        Number(tag.match(new RegExp(` ${name}="([\\d.]+)"`))?.[1]);
      const r = read("r");
      return {
        x: read("cx"),
        y: read("cy"),
        rx: read("rx") || r,
        ry: read("ry") || r,
      };
    })
    .filter((eye) => eye.rx > 5);
  const [left, right] = eyes;
  expect(eyes).toHaveLength(2);
  expect(right.y).toBe(left.y);
  return { left: left.x, right: right.x, y: left.y, rx: left.rx, ry: left.ry };
}

describe("still poses", () => {
  it("knows where every drawing's eyes are", () => {
    for (const animal of ["penguin", "cat", "corgi", "axolotl"]) {
      for (const stage of [0, 1, 2]) {
        const eyes = getSpeciesPackById(animal).stageEyes?.[stage];
        expect(eyes).toMatchObject(drawnEyes(animal, stage));
        expect(drawing(animal, stage)).toContain(`fill="${eyes?.lid}"`);
      }
    }
  });

  it("gives every mood its own eyes and, beyond idle, its own prop", () => {
    const poses = Object.values(CALM_POSES);
    expect(new Set(poses.map((pose) => pose.eyes)).size).toBe(poses.length);
    expect(new Set(poses.map((pose) => pose.prop)).size).toBe(poses.length);
  });

  it("goes back to the mood it had when the pet is only patted", () => {
    expect(calmMood("working")).toBe("working");
    expect(calmMood("clicked", "working")).toBe("working");
    expect(calmMood("clicked")).toBe("idle");
  });
});
