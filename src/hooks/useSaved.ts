import { useCallback, useEffect, useRef, useState } from "react";
import { invokeOr, listenSafe } from "../lib/tauri";

/**
 * Shows something the backend saves. What is shown comes from reads of the saved
 * state, and only from the one that began last. Events and answers can be late or
 * missing, so they only say when to read again: call the second value after each
 * change that was saved. `onEvent` is for a reaction that passes, never for what is
 * shown.
 */
export function useSaved<T>(
  command: string,
  event: string,
  start: T,
  onEvent?: (value: T) => void,
): [T, () => Promise<void>] {
  const [value, setValue] = useState(start);
  const lastRead = useRef(0);
  const react = useRef(onEvent);
  useEffect(() => {
    react.current = onEvent;
  });

  const refresh = useCallback(async () => {
    const mine = ++lastRead.current;
    const saved = await invokeOr<T | null>(command, undefined, null);
    if (saved && mine === lastRead.current) setValue(saved);
  }, [command]);

  useEffect(() => {
    let cancelled = false;
    let unlisten = () => {};
    void listenSafe<T>(event, (told) => {
      react.current?.(told.payload);
      void refresh();
    }).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlisten = fn;
      // What changed before the window listened.
      void refresh();
    });

    return () => {
      cancelled = true;
      lastRead.current += 1;
      unlisten();
    };
  }, [event, refresh]);

  return [value, refresh];
}
