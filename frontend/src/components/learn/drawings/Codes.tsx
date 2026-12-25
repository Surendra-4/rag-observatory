import { CORAL, INK, LINE, SKIPPED } from "./marks";

/** A question's vector of 16 made-up numbers, in four parts. */
const QUESTION_PARTS = [[0.7, -0.4, 0.3, 0.9], [-0.6, 0.5, -0.9, 0.2], [0.4, 0.8, -0.3, -0.7], [-0.2, 0.6, 0.9, -0.5]];
/** How well each typical part of a codebook fits that part of the question, from 0 to 1. */
const RESULTS = [[0.35, 0.9, 0.15, 0.5], [0.6, 0.25, 0.45, 0.8], [0.2, 0.55, 0.95, 0.3], [0.75, 0.4, 0.1, 0.55]];
/** One stored vector: for each part, which entry of its codebook it was rounded to. */
const CODE = [1, 3, 1, 0];

const LEFT = 18;
const PART = 48;
const STEP = 58;
const ENTRY = 17;
const BOOKS = 46;
const BAR = 30;

/** How a compressed vector is scored: the parts of the question, what each codebook gives for them, and the results that one code points to, added up. */
export function Codes() {
  const picked = CODE.map((entry, part) => RESULTS[part][entry] * BAR);
  return (
    <svg viewBox="0 0 240 178" className="block w-full overflow-visible">
      {[[1, 20], [2, 57], [3, 141]].map(([step, y]) => <text key={step} x={0} y={y} fontSize={12} fill="rgb(var(--fg-muted))">{step}</text>)}
      {QUESTION_PARTS.map((numbers, part) => {
        const x = LEFT + part * STEP;
        return (
          <g key={part}>
            <rect x={x} y={0} width={PART} height={32} fill="none" stroke={INK} strokeWidth={1} />
            <path d={`M${x} 16h${PART}`} stroke={SKIPPED} strokeWidth={0.5} />
            <path d={numbers.map((n, i) => `M${x + 7.5 + i * 11} 16v${(-n * 13).toFixed(1)}`).join("")} stroke={INK} strokeWidth={3} />
            {RESULTS[part].map((result, entry) => {
              const y = BOOKS + entry * ENTRY;
              const chosen = CODE[part] === entry;
              return (
                <g key={entry}>
                  <text x={x + 5} y={y + 10.5} textAnchor="middle" fontSize={10.5} fontWeight={chosen ? 700 : 400} fill={chosen ? "rgb(var(--accent-text))" : "rgb(var(--fg-muted))"}>{entry + 1}</text>
                  <rect x={x + 14} y={y + 3.5} width={result * BAR} height={7} fill={chosen ? CORAL : "none"} stroke={chosen ? CORAL : SKIPPED} strokeWidth={0.75} />
                </g>
              );
            })}
            <rect x={x} y={127} width={20} height={20} fill="none" stroke={CORAL} strokeWidth={LINE} />
            <text x={x + 10} y={141.2} textAnchor="middle" fontSize={12} fontWeight={700} fill="rgb(var(--accent-text))">{CODE[part] + 1}</text>
            <rect x={LEFT + picked.slice(0, part).reduce((sum, width) => sum + width + 2, 0)} y={159} width={picked[part]} height={10} fill={CORAL} />
          </g>
        );
      })}
    </svg>
  );
}
