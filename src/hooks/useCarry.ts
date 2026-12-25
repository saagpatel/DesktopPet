import { useEffect, useMemo, useRef, type PointerEvent } from "react";
import { LogicalPosition, getCurrentWindow } from "@tauri-apps/api/window";

/** A press that moves less than this is a pat, not a lift. */
const LIFT_AFTER = 4;

interface Point {
  x: number;
  y: number;
}

interface Carried {
  onLift: (at: Point) => void;
  onMove: (at: Point) => void;
  /** `lifted` is false when the press never became a drag. */
  onDrop: (lifted: boolean) => void;
}

/**
 * Drags the pet's window along with the pointer. macOS can drag a window by
 * itself, but then never says when it was let go, and a pet has to land.
 */
export function useCarry({ onLift, onMove, onDrop }: Carried) {
  const callbacks = useRef({ onLift, onMove, onDrop });
  useEffect(() => {
    callbacks.current = { onLift, onMove, onDrop };
  });
  const press = useRef<{ from: Point; window: Point | null } | null>(null);
  const lifted = useRef(false);
  const wanted = useRef<Point | null>(null);
  const sending = useRef(false);

  return useMemo(() => {
    /** One position on its way at a time; only the newest one matters. */
    const send = async () => {
      if (sending.current) return;
      sending.current = true;
      try {
        while (wanted.current) {
          const { x, y } = wanted.current;
          wanted.current = null;
          await getCurrentWindow().setPosition(new LogicalPosition(x, y));
        }
      } catch (error) {
        console.warn("[petWindow:carry]", error);
      } finally {
        sending.current = false;
      }
    };

    const end = () => {
      if (!press.current) return;
      press.current = null;
      callbacks.current.onDrop(lifted.current);
      lifted.current = false;
    };

    return {
      onPointerDown: async (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const started = {
          from: { x: event.screenX, y: event.screenY },
          window: null as Point | null,
        };
        press.current = started;
        try {
          const current = getCurrentWindow();
          const [position, scale] = await Promise.all([
            current.outerPosition(),
            current.scaleFactor(),
          ]);
          started.window = { x: position.x / scale, y: position.y / scale };
        } catch (error) {
          console.warn("[petWindow:lift]", error);
        }
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        const { current } = press;
        if (!current) return;
        const at = { x: event.screenX, y: event.screenY };
        const moved = { x: at.x - current.from.x, y: at.y - current.from.y };
        if (!lifted.current) {
          if (Math.hypot(moved.x, moved.y) < LIFT_AFTER) return;
          lifted.current = true;
          callbacks.current.onLift(at);
        }
        callbacks.current.onMove(at);
        if (current.window) {
          wanted.current = {
            x: current.window.x + moved.x,
            y: current.window.y + moved.y,
          };
          void send();
        }
      },
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
    };
  }, []);
}
