import { describe, expect, it } from "vitest";
import { PENDULUM_SECONDS, Swing } from "../swing";

/** Runs for a while and returns the pose after every frame. */
function run(swing: Swing, seconds: number, framesPerSecond = 60) {
  const poses = [];
  for (let i = 0; i < seconds * framesPerSecond; i++) {
    swing.advance(1 / framesPerSecond);
    poses.push(swing.pose);
  }
  return poses;
}

const last = <T>(list: T[]) => list[list.length - 1];

describe("swing", () => {
  it("keeps a pendulum's time after one small push", () => {
    const swing = new Swing();
    swing.grab();
    run(swing, 3);
    swing.push(0.35);
    const angles = run(swing, 4, 240).map((pose) => pose.angle);
    const crossings = angles.flatMap((angle, i) =>
      i > 0 && angles[i - 1] < 0 && angle >= 0 ? [i / 240] : [],
    );
    expect(crossings.length).toBeGreaterThanOrEqual(3);
    const period = (crossings[2] - crossings[0]) / 2;
    expect(Math.abs(period / PENDULUM_SECONDS - 1)).toBeLessThan(0.05);
  });

  it("trails behind the hand and swings past when the hand stops", () => {
    const swing = new Swing();
    swing.grab();
    swing.carry(4, 0);
    const moving = last(run(swing, 0.5));
    expect(moving.angle).toBeLessThan(-0.15);
    swing.carry(0, 0);
    const after = run(swing, 0.6).map((pose) => pose.angle);
    expect(Math.max(...after)).toBeGreaterThan(0.15);
  });

  it("squashes on landing, then sleeps with nothing left over", () => {
    const swing = new Swing();
    swing.grab();
    swing.carry(3, 2);
    run(swing, 0.4);
    swing.release();
    const landing = run(swing, 3);
    expect(Math.min(...landing.map((pose) => pose.stretch))).toBeLessThan(
      -0.08,
    );
    expect(swing.awake).toBe(false);
    expect(swing.pose).toEqual({ angle: 0, feet: 0, stretch: 0, flap: 0 });
  });

  it("is not pushed by a hand that has let go", () => {
    const landing = (late: number) => {
      const swing = new Swing();
      swing.grab();
      swing.advance(0.2);
      swing.release();
      swing.carry(late, late);
      swing.advance(0.05);
      return swing.pose;
    };
    expect(landing(20)).toEqual(landing(0));
  });

  it("moves the same at 30, 60 and 120 frames a second", () => {
    const [slow, usual, fast] = [30, 60, 120].map((rate) => {
      const swing = new Swing();
      swing.grab();
      swing.carry(3, 0);
      return last(run(swing, 0.5, rate)).angle;
    });
    expect(slow).toBeCloseTo(usual, 2);
    expect(fast).toBeCloseTo(usual, 2);
  });

  it("stays in one piece when shaken wildly or paused for a minute", () => {
    const swing = new Swing();
    swing.grab();
    for (let i = 0; i < 400; i++) {
      swing.carry(i % 2 ? 400 : -400, i % 3 ? -300 : 300);
      swing.advance(i % 50 ? 1 / 60 : 60);
      const { angle, feet, stretch, flap } = swing.pose;
      expect(Math.abs(angle)).toBeLessThanOrEqual(1.25);
      expect(Math.abs(feet)).toBeLessThanOrEqual(2.5);
      expect(stretch).toBeGreaterThanOrEqual(-0.32);
      expect(flap).toBeLessThanOrEqual(1);
    }
    swing.release();
    run(swing, 4);
    expect(swing.awake).toBe(false);
  });

  it("sleeps in a still hand, keeps its pose and wakes with the hand", () => {
    const swing = new Swing();
    swing.grab();
    swing.carry(3, 1);
    run(swing, 0.4);
    swing.carry(0, 0);
    run(swing, 10);
    expect(swing.awake).toBe(false);
    expect(swing.hanging).toBe(true);
    expect(swing.pose.stretch).toBeCloseTo(0.05, 2);
    swing.carry(2, 0);
    expect(swing.awake).toBe(true);
    expect(last(run(swing, 0.4)).angle).toBeLessThan(-0.05);
  });

  it("is asleep until someone touches it", () => {
    const swing = new Swing();
    swing.advance(1);
    expect(swing.awake).toBe(false);
  });
});
