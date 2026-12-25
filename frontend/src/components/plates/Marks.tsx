import type { Colour, Mark } from "./pen";

const COLOURS: ReadonlySet<string> = new Set<Colour>(["line", "shade", "paper", "wash", "glass", "pane", "lens", "glint", "cloth", "foil", "ray", "gold"]);

/** Paths in the inks of plates.module.css. The drawing around them sets no fill and the line's colour, so neither is repeated here. */
export function Marks({ marks, gradients }: { marks: readonly Mark[]; gradients?: string }) {
  return marks.map(({ d, stroke, width, fill }, i) => (
    <path
      key={i}
      d={d}
      fill={fill && (COLOURS.has(fill) ? `var(--plate-${fill})` : `url(#${gradients}-${fill})`)}
      stroke={width ? stroke && `var(--plate-${stroke})` : "none"}
      strokeWidth={width}
    />
  ));
}
