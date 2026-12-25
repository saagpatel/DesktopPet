import {
  useEffect,
  useMemo,
  useRef,
  type DragEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { LogicalPosition, getCurrentWindow } from "@tauri-apps/api/window";
import { inTurn } from "../lib/windowTurns";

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
  kind: string;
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
      sending.current = inTurn(sendAll).finally(() => {
        sending.current = null;
        if (wanted.current) send();
      });
    };

    const placeOf = ({ window, moved }: Press) =>
      window && moved && { x: window.x + moved.x, y: window.y + moved.y };
    const place = (of: Press) => {
      const to = placeOf(of);
      if (!to) return;
      wanted.current = to;
      send();
    };

    const letGo = () => {
      if (!press.current) return;
      press.current = null;
      callbacks.current.onHold(false);
    };
    const end = ({ pointerId }: PointerEvent<HTMLElement>) => {
      if (press.current?.pointer === pointerId) letGo();
    };

    return {
      onPointerDown: async (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        // The last release may never have arrived: let go before taking hold. A new
        // finger has a new number, but it is the first of its kind only when no other
        // one is down.
        end(event);
        if (event.isPrimary && press.current?.kind === event.pointerType)
          letGo();
        if (press.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        dragged.current = false;
        const started: Press = {
          pointer: event.pointerId,
          kind: event.pointerType,
          from: { x: event.screenX, y: event.screenY },
          window: null,
          moved: null,
        };
        press.current = started;
        callbacks.current.onHold(true);
        try {
          await inTurn(async () => {
            const current = getCurrentWindow();
            const [position, scale] = await Promise.all([
              current.outerPosition(),
              current.scaleFactor(),
            ]);
            started.window = { x: position.x / scale, y: position.y / scale };
            // A quick hand may have moved, let go or even taken hold again before the
            // answer. The next press waits until the pet is where this one left it.
            if (!started.moved) return;
            wanted.current = placeOf(started);
            await sendAll();
          });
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
