/**
 * The weight of a pet that is picked up. The hand holds it by the head and the
 * body hangs below, so it trails, swings and settles like a pendulum; a spring
 * squashes it when it lands. Lengths are pet heights, angles are radians.
 */

const STEPS_PER_SECOND = 240;
const STEP = 1 / STEPS_PER_SECOND;
/** Never catch up on more than this after a pause. */
const LONGEST_FRAME = 0.1;

const GRAVITY = 26;
const LENGTH = 0.62;
const SWING_DAMPING = 1.5;
/** How strongly steady motion alone makes the body trail. */
const AIR = 3.2;
const FURTHEST = 1.25;

const SQUASH_STIFFNESS = 420;
const SQUASH_DAMPING = 17;

/** How much longer the body gets while it hangs. */
const HANG = 0.05;

const FEET_FOLLOW = 9;
const ASLEEP_BELOW = 2e-5;

export const PENDULUM_SECONDS = 2 * Math.PI * Math.sqrt(LENGTH / GRAVITY);

export interface SwingPose {
  /** Lean of the body; positive swings the feet to the right. */
  angle: number;
  /** The feet lag behind the body by this much more. */
  feet: number;
  /** Height change: below 0 is squashed, above 0 is stretched. */
  stretch: number;
  /** 0 with wings folded, 1 with wings thrown out. */
  flap: number;
}

export class Swing {
  private angle = 0;
  private spin = 0;
  private feet = 0;
  private stretch = 0;
  private stretchSpeed = 0;
  private held = false;
  private handSpeed = { x: 0, y: 0 };
  private bodySpeed = { x: 0, y: 0 };
  private left = 0;

  /** The hand takes hold. The body stretches a little under its own weight. */
  grab(): void {
    this.held = true;
    this.handSpeed = { x: 0, y: 0 };
    this.bodySpeed = { x: 0, y: 0 };
    this.stretchSpeed += 0.9;
  }

  /** How fast the hand moves now, in pet heights a second; y grows downwards. */
  carry(x: number, y: number): void {
    // The last movement may be told after the pet was let go. It has no hand then.
    if (this.held) this.handSpeed = { x, y };
  }

  /** The hand lets go: the pet lands where it is and squashes. */
  release(): void {
    if (!this.held) return;
    this.held = false;
    const fall = Math.min(3, Math.abs(this.handSpeed.y) * 0.3);
    this.handSpeed = { x: 0, y: 0 };
    this.stretchSpeed -= 2.6 + fall + Math.min(1.5, Math.abs(this.angle) * 2);
  }

  /** Sets it swinging without a hand, for the test page. */
  push(speed: number): void {
    this.spin += speed;
  }

  /** In the hand, also when nothing moves any more. */
  get hanging(): boolean {
    return this.held;
  }

  /** False when the next step would change nothing that can be seen. */
  get awake(): boolean {
    const speeds = this.held ? [this.handSpeed, this.bodySpeed] : [];
    const travel = speeds.reduce((sum, { x, y }) => sum + x ** 2 + y ** 2, 0);
    const stretch = this.stretch - (this.held ? HANG : 0);
    const swing =
      this.spin ** 2 / 2 + (GRAVITY / LENGTH) * (1 - Math.cos(this.angle));
    const squash =
      this.stretchSpeed ** 2 / 2 + (SQUASH_STIFFNESS * stretch ** 2) / 2;
    return (
      travel + swing + squash + (this.feet - this.angle) ** 2 > ASLEEP_BELOW
    );
  }

  get pose(): SwingPose {
    if (!this.held && !this.awake)
      return { angle: 0, feet: 0, stretch: 0, flap: 0 };
    const effort = Math.abs(this.spin) * 0.12 + Math.abs(this.angle) * 0.7;
    return {
      angle: this.angle,
      feet: this.feet - this.angle,
      stretch: this.stretch,
      flap: Math.min(1, effort + Math.max(0, this.stretch) * 3),
    };
  }

  /** Advances by a frame of any length in fixed steps. */
  advance(seconds: number): void {
    this.left += Math.min(Math.max(seconds, 0), LONGEST_FRAME);
    while (this.left >= STEP) {
      this.left -= STEP;
      if (this.awake) this.step();
    }
  }

  private step(): void {
    // The hand is seen in jumps; smoothing its speed gives a usable push.
    const reach = Math.min(1, 30 * STEP);
    const pushX = (this.handSpeed.x - this.bodySpeed.x) * reach;
    const pushY = (this.handSpeed.y - this.bodySpeed.y) * reach;
    this.bodySpeed.x += pushX;
    this.bodySpeed.y += pushY;

    // On the ground the feet hold it up, so it rights itself much sooner.
    const grip = this.held ? 1 : 3.4;
    const weight = Math.max(4, GRAVITY - pushY / STEP);
    const pull =
      -(weight / LENGTH) * Math.sin(this.angle) -
      (pushX / STEP / LENGTH + (AIR * this.bodySpeed.x) / LENGTH) *
        Math.cos(this.angle);
    this.spin += (pull - SWING_DAMPING * grip * this.spin) * STEP;
    this.angle += this.spin * STEP;
    if (Math.abs(this.angle) > FURTHEST) {
      this.angle = Math.sign(this.angle) * FURTHEST;
      this.spin *= -0.2;
    }
    this.feet += (this.angle - this.feet) * FEET_FOLLOW * STEP;

    const hang = this.held
      ? HANG + Math.max(-0.05, Math.min(0.09, -this.bodySpeed.y * 0.012))
      : 0;
    this.stretchSpeed +=
      (SQUASH_STIFFNESS * (hang - this.stretch) -
        SQUASH_DAMPING * this.stretchSpeed) *
      STEP;
    this.stretch += this.stretchSpeed * STEP;
    this.stretch = Math.max(-0.32, Math.min(0.24, this.stretch));
  }
}
