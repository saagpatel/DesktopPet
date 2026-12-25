import type { ReactNode } from "react";
import {
  CALM_POSES,
  type CalmMood,
  type CalmProp,
  type EyeShape,
} from "../../pets/calmPoses";
import type { PetSpeciesPack, StageEyes } from "../../pets/species";

type Anchors = PetSpeciesPack["accessoryAnchors"];

const INK = "#2f2a33";

function Eyes({ eyes, shape }: { eyes: StageEyes; shape: EyeShape }) {
  if (shape === "open") return null;
  const { y, rx, ry, lid } = eyes;
  return (
    <>
      {[eyes.left, eyes.right].map((x) => {
        if (shape === "lowered") {
          // Soft upper lids, a third of the way down: looking at the screen.
          const edge = `${x - rx - 1} ${y - ry * 0.2} Q${x} ${y - ry * 0.62} ${x + rx + 1} ${y - ry * 0.2}`;
          return (
            <g key={x}>
              <path
                d={`M${edge} L${x + rx + 2} ${y - ry - 2} H${x - rx - 2} Z`}
                fill={lid}
              />
              <path
                d={`M${edge}`}
                stroke={INK}
                strokeWidth={2}
                strokeLinecap="round"
                fill="none"
              />
            </g>
          );
        }
        if (shape === "wide") {
          return (
            <g key={x}>
              <ellipse cx={x} cy={y} rx={rx + 2} ry={ry + 2.5} fill="#fff" />
              <circle cx={x} cy={y} r={rx * 0.72} fill={INK} />
              <circle cx={x + 2.6} cy={y - 3} r={rx * 0.26} fill="#fff" />
              <circle cx={x - 2.4} cy={y + 2.8} r={rx * 0.14} fill="#fff" />
            </g>
          );
        }
        const bend = shape === "smiling" ? -ry : ry * 0.75;
        const base = shape === "smiling" ? y + ry * 0.35 : y;
        return (
          <g key={x}>
            <ellipse cx={x} cy={y} rx={rx + 1.5} ry={ry + 1.5} fill={lid} />
            <path
              d={`M${x - rx * 0.8} ${base} Q${x} ${base + bend} ${x + rx * 0.8} ${base}`}
              stroke={INK}
              strokeWidth={3.4}
              strokeLinecap="round"
              fill="none"
            />
          </g>
        );
      })}
    </>
  );
}

const star = (x: number, y: number, size: number, fill: string) => (
  <path
    key={`${x} ${y}`}
    d={`M${x} ${y - size} Q${x} ${y} ${x + size} ${y} Q${x} ${y} ${x} ${y + size} Q${x} ${y} ${x - size} ${y} Q${x} ${y} ${x} ${y - size} Z`}
    fill={fill}
  />
);

/** Behind the animal. */
const BACK: Partial<Record<CalmProp, ReactNode>> = {
  halo: (
    <>
      <defs>
        <radialGradient id="calm-halo">
          <stop offset="0.45" stopColor="#ffe08a" stopOpacity="0.95" />
          <stop offset="0.75" stopColor="#ffc94d" stopOpacity="0.5" />
          <stop offset="1" stopColor="#ffc94d" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx={100} cy={106} r={98} fill="url(#calm-halo)" />
    </>
  ),
};

/** In front of the animal, moving with the page and not with its tilt. */
function front(prop: CalmProp, anchors: Anchors): ReactNode {
  if (prop === "laptop") {
    const y = anchors.left.y + 20;
    return (
      <>
        <rect x={66} y={y} width={68} height={42} rx={5} fill="#4b5563" />
        <rect
          x={66}
          y={y}
          width={68}
          height={42}
          rx={5}
          fill="none"
          stroke="#1f2937"
          strokeWidth={2}
        />
        <circle cx={100} cy={y + 21} r={5} fill="#e5e7eb" />
        <path
          d={`M56 ${y + 43} H144 L139 ${y + 50} H61 Z`}
          fill="#9ca3af"
          stroke="#1f2937"
          strokeWidth={2}
          strokeLinejoin="round"
        />
      </>
    );
  }
  if (prop === "mug") {
    const x = anchors.right.x - 4;
    const y = anchors.right.y + 8;
    return (
      <>
        <path
          d={`M${x + 13} ${y + 7} q12 0 12 9 t-13 9`}
          stroke="#b45309"
          strokeWidth={5}
          fill="none"
        />
        <path
          d={`M${x - 15} ${y} H${x + 15} V${y + 24} q0 8 -8 8 H${x - 7} q-8 0 -8 -8 Z`}
          fill="#f97316"
          stroke="#9a3412"
          strokeWidth={2}
        />
        <ellipse cx={x} cy={y + 1} rx={14} ry={4} fill="#5b3419" />
        {[-7, 5].map((at) => (
          <path
            key={at}
            d={`M${x + at} ${y - 6} q-6 -7 0 -13 t0 -13`}
            stroke="#94a3b8"
            strokeWidth={3}
            strokeLinecap="round"
            fill="none"
          />
        ))}
      </>
    );
  }
  if (prop === "confetti") {
    const bits: [number, number, number, string][] = [
      [24, 52, 20, "#ef4444"], [44, 22, -35, "#f59e0b"], [70, 10, 15, "#22c55e"],
      [130, 9, -20, "#3b82f6"], [158, 24, 40, "#ec4899"], [177, 54, -10, "#f59e0b"],
      [14, 92, 60, "#3b82f6"], [187, 94, 25, "#22c55e"], [30, 128, -25, "#ec4899"],
      [172, 130, 50, "#ef4444"],
    ]; // prettier-ignore
    return (
      <>
        {bits.map(([x, y, turn, fill], index) =>
          index % 3 === 1 ? (
            <circle key={index} cx={x} cy={y} r={5} fill={fill} />
          ) : (
            <rect
              key={index}
              x={x - 7}
              y={y - 3.5}
              width={14}
              height={7}
              rx={2}
              fill={fill}
              transform={`rotate(${turn} ${x} ${y})`}
            />
          ),
        )}
      </>
    );
  }
  return (
    <>
      {star(30, 48, 14, "#f59e0b")}
      {star(172, 40, 18, "#f59e0b")}
      {star(20, 126, 9, "#fbbf24")}
      {star(182, 122, 12, "#fbbf24")}
      {star(60, 14, 8, "#fbbf24")}
    </>
  );
}

const layer = "absolute inset-0 w-full h-full pointer-events-none";

interface Props {
  mood: CalmMood;
  /** Just patted: it keeps its pose and smiles with its eyes. */
  patted?: boolean;
  eyes?: StageEyes;
  anchors: Anchors;
  children: ReactNode;
}

/** Holds the pet in one still pose. Nothing in here moves. */
export function CalmPose({ mood, patted, eyes, anchors, children }: Props) {
  const pose = CALM_POSES[mood];
  return (
    <div
      className="pet-still relative w-[210px] h-[210px]"
      data-mood={mood}
      data-patted={patted || undefined}
    >
      {pose.prop && BACK[pose.prop] && (
        <svg viewBox="0 0 200 200" className={layer} aria-hidden="true">
          {BACK[pose.prop]}
        </svg>
      )}
      <div
        className="relative w-full h-full"
        style={{
          transformOrigin: "50% 92%",
          transform: `translateY(${-pose.lift / 2}%) rotate(${pose.tilt}deg) scale(${pose.squash.join(", ")})`,
        }}
      >
        {children}
        {eyes && (
          <svg viewBox="0 0 200 200" className={layer} aria-hidden="true">
            <Eyes eyes={eyes} shape={patted ? "smiling" : pose.eyes} />
          </svg>
        )}
      </div>
      {pose.prop && (
        <svg viewBox="0 0 200 200" className={layer} aria-hidden="true">
          {front(pose.prop, anchors)}
        </svg>
      )}
    </div>
  );
}
