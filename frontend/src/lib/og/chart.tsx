import { barAbout, lineAbout } from "@/components/findings/looks";
import { drawingOf, HEIGHT } from "@/components/findings/sweep";
import type { Bars, Block, Post, Sweep } from "@/lib/findings/types";
import { labelled, printerFor } from "@/lib/findings/units";
import { INKS } from "./paper";

type Drawn = Extract<Block, { type: "sweep" | "bars" | "sets" }>;
const isDrawn = (block: Block): block is Drawn => block.type === "sweep" || block.type === "bars" || block.type === "sets";

const [WIDTH, PLOT, DOT] = [208, 116, 7];
/** The row over the plot, where the number stands: there no line runs through it. */
const TOP = 40;

const Caption = ({ of: { title, y } }: { of: Pick<Sweep, "title" | "y"> }) => (
  <div style={{ marginTop: 10, fontFamily: "Castoro", fontStyle: "italic", fontSize: 21, lineHeight: 1.3, color: INKS["fg-muted"], textWrap: "balance" }}>{y.label.includes(" ") ? y.label : title}</div>
);

/**
 * The small chart that stands beside this post in the list of findings (components/findings/EntryChart.tsx), drawn without a
 * style sheet: the same chart, the same mark and the same numbers, which a test compares.
 */
export function PostChart({ post: { chart, sections, results } }: { post: Post }) {
  const charts = sections.flatMap(({ blocks }) => blocks.filter(isDrawn));
  const block = charts.find(({ of }) => of === chart?.of) ?? charts[0];
  if (!block) return null;
  if (block.type === "sweep") {
    const sweep = results.sweeps[block.of];
    return <Lines sweep={sweep} about={lineAbout(sweep.series, block.about)} at={chart?.at === undefined ? sweep.usual : Number(results.facts[chart.at])} />;
  }
  const bars = results.bars[block.type === "bars" ? block.of : block.of[0].bars];
  return <Rows bars={bars} about={barAbout(bars, block.about)} />;
}

function Lines({ sweep, about, at }: { sweep: Sweep; about: number; at?: number }) {
  const { x, y, series } = sweep;
  const points = [...series[about].points].sort((a, b) => a.x - b.x);
  const picked = points.find((point) => point.x === at) ?? points[points.length - 1];
  const lines = drawingOf(sweep).lines.map((line) => line.points.map((point) => ({ x: DOT + point.x * (WIDTH - 2 * DOT), y: TOP + (point.y / HEIGHT) * PLOT })));
  const mark = lines[about][points.indexOf(picked)];
  const path = (line: readonly { x: number; y: number }[]) => `M${line.map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}`;
  const foot = TOP + PLOT;
  /** The number stands over its mark, or ends where the drawing does. */
  const side = mark.x < WIDTH * 0.25 ? "flex-start" : mark.x > WIDTH * 0.75 ? "flex-end" : "center";
  const room = side === "center" ? 2 * Math.min(mark.x, WIDTH - mark.x) : WIDTH;
  return (
    <div style={{ display: "flex", flexDirection: "column", width: WIDTH }}>
      <div style={{ display: "flex", position: "relative", width: WIDTH, height: foot + 8 }}>
        <svg width={WIDTH} height={foot + 8} viewBox={`0 0 ${WIDTH} ${foot + 8}`} fill="none" strokeLinejoin="round" strokeLinecap="round">
          <path d={`M0 ${foot}H${WIDTH}`} stroke={INKS["border-strong"]} strokeWidth="1.5" />
          {lines.map((line, i) => i !== about && <path key={i} d={path(line)} stroke={INKS["border-strong"]} strokeWidth="1.75" />)}
          <path d={path(lines[about])} stroke={INKS.fg} strokeWidth="3" />
          <path d={`M${mark.x.toFixed(1)} ${TOP - 6}V${foot + 6}`} stroke={INKS.accent} strokeWidth="2" strokeDasharray="1 5" />
          <circle cx={mark.x.toFixed(1)} cy={mark.y.toFixed(1)} r={DOT} fill={INKS.accent} stroke={INKS.bg} strokeWidth="2.5" />
        </svg>
        <div style={{ position: "absolute", left: side === "center" ? mark.x - room / 2 : 0, top: 0, width: room, display: "flex", justifyContent: side, whiteSpace: "nowrap", color: INKS["accent-text"], fontSize: 25, fontWeight: 600, lineHeight: 1.2 }}>{printerFor(y.unit, [picked.y])(picked.y)}</div>
      </div>
      <div style={{ marginTop: 6, fontSize: 18, lineHeight: 1.3, color: INKS["fg-muted"], textWrap: "balance" }}>{labelled(x.label, picked.x, x.unit)}</div>
      <Caption of={sweep} />
    </div>
  );
}

function Rows({ bars, about }: { bars: Bars; about: number }) {
  const values = bars.bars.map(({ value }) => value);
  const show = printerFor(bars.y.unit, values);
  const most = bars.y.unit === "share" ? 1 : Math.max(...values.map(Math.abs)) || 1;
  return (
    <div style={{ display: "flex", flexDirection: "column", width: WIDTH }}>
      {bars.bars.map(({ name, value }, i) => (
        <div key={name} style={{ display: "flex", flexDirection: "column", marginBottom: 14, fontSize: 20, lineHeight: 1.2, fontWeight: i === about ? 600 : 400, color: i === about ? INKS["accent-text"] : INKS.fg }}>
          <div style={{ display: "flex", justifyContent: "space-between" }}><div>{name}</div><div>{show(value)}</div></div>
          <div style={{ display: "flex", marginTop: 6, height: 10, borderLeft: `1px solid ${INKS["border-strong"]}` }}><div style={{ width: `${(Math.abs(value) / most) * 100}%`, height: "100%", background: i === about ? INKS.accent : INKS.fg }} /></div>
        </div>
      ))}
      <Caption of={bars} />
    </div>
  );
}
