import { invokeQuiet } from "./tauri";

/** A press picks the pet up, and a click pats it. */
const PRESSES = ["pointerdown", "mousedown", "click"] as const;

/** A right click on the pet opens the panel. On a Mac, so does a Control click. */
export function openPanelFromPet(target: Window = window) {
  const isMac = navigator.userAgent.includes("Mac");
  const keepFromPet = (event: MouseEvent) => {
    if (event.button === 2 || (isMac && event.button === 0 && event.ctrlKey)) {
      event.stopPropagation();
    }
  };
  const open = (event: MouseEvent) => {
    event.preventDefault();
    invokeQuiet("show_panel");
  };
  for (const press of PRESSES) {
    target.addEventListener(press, keepFromPet, true);
  }
  target.addEventListener("contextmenu", open);
  return () => {
    for (const press of PRESSES) {
      target.removeEventListener(press, keepFromPet, true);
    }
    target.removeEventListener("contextmenu", open);
  };
}
