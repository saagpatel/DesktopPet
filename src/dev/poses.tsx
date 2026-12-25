import ReactDOM from "react-dom/client";
import { PetCharacter } from "../components/pet/PetCharacter";
import { CALM_POSES, type CalmMood } from "../pets/calmPoses";
import "../tailwind.css";
import "../components/pet/animations.css";

// ?blind=1 hides the words, for asking someone what each pose means.
const params = new URLSearchParams(window.location.search);
const blind = params.has("blind");
const stages = blind ? [2] : [0, 1, 2];
const animals = blind ? ["penguin"] : ["penguin", "cat", "corgi", "axolotl"];
const moods = Object.keys(CALM_POSES) as CalmMood[];

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div style={{ background: "#e8ecef", padding: 12, width: "max-content" }}>
    {animals.flatMap((animal) =>
      stages.map((stage) => (
        <div key={`${animal} ${stage}`} style={{ display: "flex" }}>
          {moods.map((mood, index) => (
            <figure key={mood} style={{ margin: 6, textAlign: "center" }}>
              <PetCharacter
                stage={stage}
                accessories={
                  stage === 2 && !blind ? ["party_hat", "scarf"] : []
                }
                speciesId={animal}
                calmMood={mood}
              />
              <figcaption style={{ font: "13px system-ui" }}>
                {blind ? index + 1 : mood}
              </figcaption>
            </figure>
          ))}
        </div>
      )),
    )}
  </div>,
);
