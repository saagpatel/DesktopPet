import { useCallback, useEffect, useMemo, useRef } from "react";
import { Swing } from "../pets/swing";

/** On-screen height of a pet, which is the length unit of the swing. */
const PET_PIXELS = 210;

export interface SwingHandle {
  /** Goes on the element that hangs from the hand. */
  ref: (element: HTMLElement | null) => void;
  grab: (x: number, y: number) => void;
  /** Where the hand is now, in screen points. */
  carry: (x: number, y: number) => void;
  release: () => void;
}

/**
 * Moves an element like a weight on a string. The pose goes straight into CSS
 * variables, and frames are asked for only while something is still moving, also in
 * the hand.
 */
export function useSwing(enabled: boolean): SwingHandle {
  const swing = useRef(new Swing());
  const element = useRef<HTMLElement | null>(null);
  const frame = useRef(0);
  const last = useRef(0);
  const hand = useRef({ x: 0, y: 0 });
  const seen = useRef({ x: 0, y: 0 });

  const show = useCallback(() => {
    const target = element.current;
    if (!target) return;
    const { angle, feet, stretch, flap } = swing.current.pose;
    // A still hand keeps the pose; only at rest on the ground it goes away.
    const moving = swing.current.awake || swing.current.hanging;
    target.toggleAttribute("data-swinging", moving);
    const values: Record<string, string> = {
      "--swing-angle": `${-angle}rad`,
      "--swing-feet": `${-feet}rad`,
      "--swing-flap": `${flap}`,
      "--swing-tall": `${1 + stretch}`,
      "--swing-wide": `${1 - stretch * 0.7}`,
      // It hangs from the head, but lands on its feet.
      "--swing-from": stretch < 0 ? "91%" : "24%",
    };
    for (const [name, value] of Object.entries(values)) {
      if (moving) target.style.setProperty(name, value);
      else target.style.removeProperty(name);
    }
  }, []);

  /** Moves on to `now`, with what the hand has done since the last time. */
  const follow = useCallback((now: number, shortest = 1 / 1000) => {
    const seconds = Math.max((now - last.current) / 1000, shortest);
    last.current = now;
    swing.current.carry(
      (hand.current.x - seen.current.x) / PET_PIXELS / seconds,
      (hand.current.y - seen.current.y) / PET_PIXELS / seconds,
    );
    seen.current = { ...hand.current };
    swing.current.advance(seconds);
  }, []);

  const tick = useCallback(
    (now: number) => {
      follow(now);
      show();
      frame.current = swing.current.awake ? requestAnimationFrame(tick) : 0;
    },
    [follow, show],
  );

  const wake = useCallback(() => {
    if (frame.current) return;
    // The frame before this one, so that the first step has a real length.
    last.current = performance.now() - 1000 / 60;
    frame.current = requestAnimationFrame(tick);
  }, [tick]);

  const stop = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    swing.current = new Swing();
    show();
  }, [show]);

  useEffect(() => {
    if (!enabled) stop();
  }, [enabled, stop]);
  useEffect(() => stop, [stop]);

  return useMemo(
    () => ({
      ref: (next) => {
        element.current = next;
      },
      grab: (x, y) => {
        if (!enabled) return;
        hand.current = { x, y };
        seen.current = { x, y };
        swing.current.grab();
        wake();
      },
      carry: (x, y) => {
        // Browsers repeat the last position when the page changes under the pointer.
        if (x === hand.current.x && y === hand.current.y) return;
        hand.current = { x, y };
        if (swing.current.hanging) wake();
      },
      release: () => {
        if (!swing.current.hanging) return;
        // The last movement may not have had its frame yet. It is often told together
        // with the release, so it counts as long as a short frame. Without one the pet
        // keeps the speed it was thrown with.
        const { x, y } = seen.current;
        if (hand.current.x !== x || hand.current.y !== y)
          follow(performance.now(), 1 / 120);
        swing.current.release();
        wake();
      },
    }),
    [enabled, follow, wake],
  );
}
