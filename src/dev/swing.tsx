import { useEffect, useRef, useState, type PointerEvent } from "react";
import ReactDOM from "react-dom/client";
import { PetCharacter } from "../components/pet/PetCharacter";
import { useSwing } from "../hooks/useSwing";
import { getSpeciesPacks } from "../pets/species";
import "../tailwind.css";
import "../components/pet/animations.css";

/** Counts the frames the page asks for, to show that none run at rest. */
const askForFrame = window.requestAnimationFrame.bind(window);
let frames = 0;
window.requestAnimationFrame = (callback) => {
  frames += 1;
  return askForFrame(callback);
};
Object.assign(window, { framesAsked: () => frames });

function Playground() {
  const [animal, setAnimal] = useState("penguin");
  const [enabled, setEnabled] = useState(true);
  const [count, setCount] = useState(0);
  const swing = useSwing(enabled);
  const pet = useRef<HTMLDivElement>(null);
  const held = useRef<{ dx: number; dy: number } | null>(null);
  const at = useRef({ x: 260, y: 160 });

  useEffect(() => {
    const timer = setInterval(() => setCount(frames), 500);
    return () => clearInterval(timer);
  }, []);

  const move = (event: PointerEvent) => {
    if (!held.current || !pet.current) return;
    at.current = {
      x: event.screenX - held.current.dx,
      y: event.screenY - held.current.dy,
    };
    pet.current.style.translate = `${at.current.x}px ${at.current.y}px`;
    swing.carry(event.screenX, event.screenY);
  };
  const drop = () => {
    held.current = null;
    swing.release();
  };

  return (
    <div style={{ background: "#e8ecef", minHeight: "100vh" }}>
      <p
        style={{
          font: "14px system-ui",
          padding: 12,
          display: "flex",
          gap: 16,
        }}
      >
        <select
          value={animal}
          onChange={(event) => setAnimal(event.target.value)}
        >
          {getSpeciesPacks().map((pack) => (
            <option key={pack.id} value={pack.id}>
              {pack.name}
            </option>
          ))}
        </select>
        <label>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />{" "}
          Swing
        </label>
        <span>Frames asked for: {count}</span>
      </p>
      <div
        ref={pet}
        className="pet-mover absolute touch-none cursor-grab"
        style={{ translate: `${at.current.x}px ${at.current.y}px` }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          held.current = {
            dx: event.screenX - at.current.x,
            dy: event.screenY - at.current.y,
          };
          swing.grab(event.screenX, event.screenY);
        }}
        onPointerMove={move}
        onPointerUp={drop}
        onPointerCancel={drop}
      >
        <PetCharacter
          stage={2}
          accessories={["party_hat"]}
          speciesId={animal}
          speciesMotionClass=""
          swingRef={swing.ref}
        />
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Playground />);
