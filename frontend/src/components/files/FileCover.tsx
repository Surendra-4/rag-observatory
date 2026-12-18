import { cn } from "@/lib/utils/cn";

const TINTS = [
  ["#FFE4D6", "#E8632B"], ["#DCEBFF", "#2F6FE4"], ["#D9F4E5", "#1E9E6A"], ["#EEE5FF", "#7A4FE0"],
  ["#FFF1C4", "#C99700"], ["#FFE0EA", "#D6336C"], ["#E2F3F8", "#1A8BB0"], ["#F1EDE6", "#8C6A3F"],
];

const KINDS: Record<string, [label: string, colour: string]> = {
  pdf: ["PDF", "#E5483B"], docx: ["Word", "#2F6FE4"], doc: ["Word", "#2F6FE4"], xlsx: ["Excel", "#1E9E6A"], xlsm: ["Excel", "#1E9E6A"],
  csv: ["CSV", "#1E9E6A"], tsv: ["TSV", "#1E9E6A"], json: ["JSON", "#7A4FE0"], md: ["Notes", "#C78A00"], txt: ["Text", "#6B6B6B"],
  log: ["Text", "#6B6B6B"], db: ["SQLite", "#1A8BB0"], sqlite: ["SQLite", "#1A8BB0"], sqlite3: ["SQLite", "#1A8BB0"],
  png: ["Image", "#D6336C"], jpg: ["Image", "#D6336C"], jpeg: ["Image", "#D6336C"],
};

/** "Tenancy agreement.pdf" → its type. Pasted text has no extension. */
export function fileKind(name: string | null | undefined): { label: string; colour: string } {
  const ext = name?.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? "";
  const [label, colour] = KINDS[ext] ?? ["Text", "#6B6B6B"];
  return { label, colour };
}

/** The name people would say: no extension. */
export function fileTitle(name: string | null | undefined): string {
  return (name ?? "Untitled file").replace(/\.[a-z0-9]{2,7}$/i, "") || "Untitled file";
}

function tint(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length];
}

/** Every file gets its own colour, kept for good, so people learn to spot it. */
export function FileCover({ name, marked, className, wide }: { name: string | null | undefined; marked?: boolean; className?: string; wide?: boolean }) {
  const [bg, accent] = tint(name ?? "");
  const kind = fileKind(name);
  const w = wide ? 330 : 280, h = wide ? 72 : 196;
  const [px, py, pw, ph] = [w * (wide ? 0.3 : 0.22), h * (wide ? 0.2 : 0.16), w * (wide ? 0.4 : 0.56), h * (wide ? 1.8 : 0.98)];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={cn("block h-auto w-full", className)} aria-hidden="true" preserveAspectRatio="xMidYMid slice">
      <rect width={w} height={h} fill={bg} />
      <circle cx={w * 0.86} cy={h * 0.18} r={h * 0.34} fill={accent} opacity="0.12" />
      <circle cx={w * 0.08} cy={h * 0.95} r={h * 0.22} fill={accent} opacity="0.1" />
      <g transform={`rotate(-4 ${w / 2} ${h / 2})`}>
        <rect x={px} y={py} width={pw} height={ph} rx={h * 0.05} fill="#fff" />
        {Array.from({ length: wide ? 3 : 7 }, (_, i) => (
          <rect
            key={i} x={px + pw * 0.12} y={py + ph * 0.2 + i * ph * 0.085} width={pw * (i % 3 ? 0.76 : 0.6)} height={Math.max(3, h * 0.022)} rx={h * 0.011}
            fill={marked && i === 3 ? "#FFC9A8" : "#E9E6E1"}
          />
        ))}
        <rect x={px + pw * 0.12} y={py + ph * 0.07} width={pw * 0.34} height={h * 0.075} rx={h * 0.037} fill={kind.colour} />
        <text x={px + pw * 0.29} y={py + ph * 0.07 + h * 0.055} textAnchor="middle" fontSize={h * 0.05} fontWeight={800} fill="#fff" fontFamily="var(--font-sans)">
          {kind.label.toUpperCase()}
        </text>
      </g>
    </svg>
  );
}
