import type { ShopItemId } from "../../lib/constants";
import type { CalmMood } from "../../pets/calmPoses";
import { getSpeciesPackById } from "../../pets/species";
import grownPenguin from "../../pets/sprites/penguin-stage-2.svg?raw";
import { CalmPose } from "./CalmPose";

interface Props {
  stage: number;
  accessories: ShopItemId[];
  speciesId: string;
  speciesMotionClass?: string;
  /** Set to hold one still pose for this mood instead of moving. */
  calmMood?: CalmMood;
  /** Receives the element that hangs from the hand when the pet is lifted. */
  swingRef?: (element: HTMLElement | null) => void;
  /** A still pet answers a pat with its eyes only. */
  patted?: boolean;
}

const ACCESSORY_GLYPHS: Record<ShopItemId, string> = {
  party_hat: "🎉",
  bow_tie: "🎀",
  sunglasses: "🕶",
  scarf: "🧣",
  apple: "🍎",
  cookie: "🍪",
};

const MOOD_WORDS: Record<CalmMood, string> = {
  idle: "resting",
  working: "working",
  break: "on a break",
  celebrating: "celebrating",
  evolving: "growing up",
};

function anchorForAccessory(
  accessory: ShopItemId,
  anchors: ReturnType<typeof getSpeciesPackById>["accessoryAnchors"],
) {
  if (accessory === "party_hat") return anchors.head;
  if (accessory === "bow_tie" || accessory === "scarf") return anchors.neck;
  if (accessory === "apple") return anchors.left;
  if (accessory === "cookie") return anchors.right;
  return anchors.head;
}

export function PetCharacter({
  stage,
  accessories,
  speciesId,
  speciesMotionClass,
  calmMood,
  swingRef,
  patted,
}: Props) {
  const species = getSpeciesPackById(speciesId);
  const stageIndex = Math.max(0, Math.min(2, stage));
  const motionClass =
    speciesMotionClass ?? `species-${species.idleBehavior.baseAnimation}`;

  const worn = accessories.map((accessory) => {
    const anchor = anchorForAccessory(accessory, species.accessoryAnchors);
    return (
      <span
        key={accessory}
        className="absolute text-xl leading-none select-none pointer-events-none drop-shadow"
        style={{
          left: `${(anchor.x / 200) * 100}%`,
          top: `${(anchor.y / 200) * 100}%`,
          transform: "translate(-50%, -50%)",
        }}
      >
        {ACCESSORY_GLYPHS[accessory]}
      </span>
    );
  });
  const name = `${species.name} stage ${stageIndex + 1}${calmMood ? `, ${MOOD_WORDS[calmMood]}${patted ? ", smiling" : ""}` : ""}`;
  const look = `w-[210px] h-[210px] object-contain drop-shadow-[0_10px_14px_rgba(15,23,42,0.14)] ${calmMood ? "" : motionClass}`;
  const drawing =
    !calmMood && species.id === "penguin" && stageIndex === 2 ? (
      // Drawn in the page, so its wings and feet can move by themselves.
      <div
        role="img"
        aria-label={name}
        className={`${look} [&>svg]:size-full`}
        dangerouslySetInnerHTML={{ __html: grownPenguin }}
      />
    ) : (
      <img src={species.stageSprites[stageIndex]} alt={name} className={look} />
    );

  return (
    <div className="relative w-[220px] h-[220px] flex items-center justify-center">
      {calmMood ? (
        <CalmPose
          mood={calmMood}
          patted={patted}
          eyes={species.stageEyes?.[stageIndex]}
          anchors={species.accessoryAnchors}
        >
          {drawing}
          {worn}
        </CalmPose>
      ) : (
        <div ref={swingRef} className="pet-swing relative w-full h-full">
          <div className="pet-swing-body relative w-full h-full flex items-center justify-center">
            {drawing}
            {worn}
          </div>
        </div>
      )}
    </div>
  );
}
