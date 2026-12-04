import type { ReactNode } from "react";

import "./assembly-line.css";

export type ModuleGlyph = "community" | "reviews" | "code" | "economy" | "stage" | "result";
export type ModuleState = "idle" | "active" | "done" | "failed";

export interface AssemblyLineModule {
  readonly key: string;
  /** Text supplied by the caller; exposed as the module title and `data-label`. */
  readonly label: string;
  readonly glyph: ModuleGlyph;
  readonly state: ModuleState;
}

export interface AssemblyLineProps {
  readonly modules: readonly AssemblyLineModule[];
  readonly variant: "hero" | "progress" | "compact";
  /**
   * True when the caller conveys the same information as text. The SVG itself
   * is always `aria-hidden`: the state is carried by the caller's list (Requirement 13.2).
   */
  readonly decorative: boolean;
}

const MODULE_SIZE: Record<AssemblyLineProps["variant"], number> = {
  hero: 72,
  progress: 56,
  compact: 36,
};
const GAP = 36;
const PAD = 6;

/** Authored line glyphs on a 24 by 24 grid, with one small decorative signal dot each. */
const GLYPHS: Record<ModuleGlyph, ReactNode> = {
  community: (
    <>
      <path d="M3 4.5h11v7H8.5l-3 2.5v-2.5H3z" />
      <path d="M17 9.5h4v7h-2v2.5l-3-2.5h-4.5v-2" />
      <circle className="assembly-dot" cx="20" cy="4" r="1.6" data-signal="yellow" />
    </>
  ),
  reviews: (
    <>
      <path
        d="M5 9l1.2 2.4 2.6.4-1.9 1.8.5 2.6L5 14.9 2.6 16.2l.5-2.6L1.2 11.8l2.6-.4z"
        transform="translate(1 -1)"
      />
      <path
        d="M13 9l1.2 2.4 2.6.4-1.9 1.8.5 2.6L13 14.9l-2.4 1.3.5-2.6-1.9-1.8 2.6-.4z"
        transform="translate(2 -1)"
      />
      <circle className="assembly-dot" cx="20" cy="5" r="1.6" data-signal="orange" />
    </>
  ),
  code: (
    <>
      <path d="M9 7l-5 5 5 5" />
      <path d="M15 7l5 5-5 5" />
      <circle className="assembly-dot" cx="12" cy="4" r="1.6" data-signal="lime" />
    </>
  ),
  economy: (
    <>
      <path d="M4 20V13M10 20V8M16 20v-5M21 20H3" />
      <circle className="assembly-dot" cx="19" cy="5" r="1.6" data-signal="red" />
    </>
  ),
  stage: <circle cx="12" cy="12" r="4" />,
  result: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="3" />
      <path d="M8 10h8M8 14h5" />
    </>
  ),
};

function FailMark(): ReactNode {
  return <path className="assembly-fail-mark" d="M9 9l6 6M15 9l-6 6" />;
}

function Orientation({
  modules,
  variant,
  orientation,
}: {
  readonly modules: readonly AssemblyLineModule[];
  readonly variant: AssemblyLineProps["variant"];
  readonly orientation: "horizontal" | "vertical";
}): ReactNode {
  const size = MODULE_SIZE[variant];
  const step = size + GAP;
  const count = modules.length;
  const span = count * size + Math.max(count - 1, 0) * GAP;
  const across = size + PAD * 2;
  const horizontal = orientation === "horizontal";
  const width = horizontal ? span + PAD * 2 : across;
  const height = horizontal ? across : span + PAD * 2;

  const center = (index: number): { readonly x: number; readonly y: number } =>
    horizontal
      ? { x: PAD + index * step + size / 2, y: PAD + size / 2 }
      : { x: PAD + size / 2, y: PAD + index * step + size / 2 };

  const first = center(0);
  const last = center(Math.max(count - 1, 0));
  const seamPath = `M${first.x} ${first.y}L${last.x} ${last.y}`;

  let lastDone = -1;
  modules.forEach((module, index) => {
    if (module.state === "done") lastDone = index;
  });
  // Fraction of the seam that is drawn: from the first module to the last done module.
  const progress = count > 1 && lastDone >= 0 ? lastDone / (count - 1) : 0;

  return (
    <svg
      className={`assembly-svg assembly-svg-${orientation}`}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      aria-hidden="true"
      focusable="false"
      fill="none"
    >
      {count > 1 ? (
        <>
          <path className="assembly-stitch" d={seamPath} />
          <path
            className="assembly-seam"
            d={seamPath}
            pathLength={1}
            style={{ strokeDashoffset: 1 - progress }}
            data-progress={progress}
          />
        </>
      ) : null}
      {modules.map((module, index) => {
        const { x, y } = center(index);
        const scale = (size * 0.5) / 24;
        return (
          <g
            key={module.key}
            className="assembly-module"
            data-state={module.state}
            data-glyph={module.glyph}
            data-label={module.label}
          >
            <title>{module.label}</title>
            <rect
              className="assembly-module-body"
              x={x - size / 2}
              y={y - size / 2}
              width={size}
              height={size}
              rx={17}
            />
            <g
              className="assembly-glyph"
              transform={`translate(${x - 12 * scale} ${y - 12 * scale}) scale(${scale})`}
            >
              {module.state === "failed" ? <FailMark /> : GLYPHS[module.glyph]}
            </g>
          </g>
        );
      })}
    </svg>
  );
}

/**
 * The stitched assembly line: rounded modules joined by one seam (Requirement 4.9, 13.3).
 * Pure presentation, so it works in server components. Motion is CSS-only and the
 * seam renders fully drawn without a transition under reduced motion (5.4).
 * Both orientations are rendered; CSS shows the horizontal one on wide viewports.
 */
export function AssemblyLine({ modules, variant, decorative }: AssemblyLineProps): ReactNode {
  return (
    <div
      className="assembly-line"
      data-variant={variant}
      data-decorative={decorative ? "true" : "false"}
      aria-hidden="true"
    >
      <Orientation modules={modules} variant={variant} orientation="horizontal" />
      <Orientation modules={modules} variant={variant} orientation="vertical" />
    </div>
  );
}
