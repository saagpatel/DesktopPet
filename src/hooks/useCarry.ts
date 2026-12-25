import {
  useEffect,
  useMemo,
  useRef,
  type DragEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { LogicalPosition, getCurrentWindow } from "@tauri-apps/api/window";

/** A press that moves less than this is a pat, not a lift. */
const LIFT_AFTER = 4;

interface Point {
  x: number;
  y: number;
}

interface Carried {
  /** True from the press on, false when it ends, whatever became of it. */
  onHold: (held: boolean) => void;
  /** The press became a drag. */
  onLift: (at: Point) => void;
  onMove: (at: Point) => void;
  /** A press that never became a drag, or one without a pointer. */
  onPat: () => void;
}

interface Press {
  /** Another finger or a pen does not take part. */
  pointer: number;
  from: Point;
  /** Where the window was, once the system has said so. */
  window: Point | null;
  /** How far the hand has come since; null until the pet is lifted. */
  moved: Point | null;
}

/**
 * Drags the pet's window along with the pointer. macOS can drag a window by
 * itself, but then never says when it was let go, and a pet has to land.
 */
export function useCarry({ onHold, onLift, onMove, onPat }: Carried) {
  const callbacks = useRef({ onHold, onLift, onMove, onPat });
  useEffect(() => {
    callbacks.current = { onHold, onLift, onMove, onPat };
  });
  const press = useRef<Press | null>(null);
  const dragged = useRef(false);
  const wanted = useRef<Point | null>(null);
  const sending = useRef<Promise<void> | null>(null);

  return useMemo(() => {
    /** One position on its way at a time; only the newest one matters. */
    const sendAll = async () => {
      while (wanted.current) {
        const { x, y } = wanted.current;
        wanted.current = null;
        try {
          await getCurrentWindow().setPosition(new LogicalPosition(x, y));
        } catch (error) {
          console.warn("[petWindow:carry]", error);
        }
      }
    };
    const send = () => {
      if (sending.current) return;
      sending.current = sendAll().finally(() => {
        sending.current = null;
        if (wanted.current) send();
      });
    };

    const place = ({ window, moved }: Press) => {
      if (!window || !moved) return;
      wanted.current = { x: window.x + moved.x, y: window.y + moved.y };
      send();
    };

    const end = ({ pointerId }: PointerEvent<HTMLElement>) => {
      if (!press.current || press.current.pointer !== pointerId) return;
      press.current = null;
      callbacks.current.onHold(false);
    };

    return {
      onPointerDown: async (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        // The last release may never have arrived: let go before taking hold.
        end(event);
        if (press.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        dragged.current = false;
        const started: Press = {
          pointer: event.pointerId,
          from: { x: event.screenX, y: event.screenY },
          window: null,
          moved: null,
        };
        press.current = started;
        callbacks.current.onHold(true);
        try {
          // The last drag may still be on its way to where it was let go.
          while (sending.current) await sending.current;
          const current = getCurrentWindow();
          const [position, scale] = await Promise.all([
            current.outerPosition(),
            current.scaleFactor(),
          ]);
          started.window = { x: position.x / scale, y: position.y / scale };
          // A quick hand may have moved, or even let go, before the answer.
          if (!press.current || press.current === started) place(started);
        } catch (error) {
          console.warn("[petWindow:lift]", error);
        }
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        const { current } = press;
        if (!current || current.pointer !== event.pointerId) return;
        // The release never arrived, for example over another app's window.
        // Another button may be down.
        if ((event.buttons & 1) === 0) return end(event);
        const at = { x: event.screenX, y: event.screenY };
        const moved = { x: at.x - current.from.x, y: at.y - current.from.y };
        if (!current.moved) {
          if (Math.hypot(moved.x, moved.y) < LIFT_AFTER) return;
          dragged.current = true;
          callbacks.current.onLift(at);
        }
        current.moved = moved;
        callbacks.current.onMove(at);
        place(current);
      },
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
      onClick: (event: MouseEvent<HTMLElement>) => {
        // A drag ends with a click too. One without a pointer, as assistive
        // tools send it, has a detail of 0 and is always a pat.
        if (dragged.current && event.detail > 0) return;
        callbacks.current.onPat();
      },
      // The browser's own image drag would take the pointer away.
      onDragStart: (event: DragEvent<HTMLElement>) => event.preventDefault(),
    };
  }, []);
}
