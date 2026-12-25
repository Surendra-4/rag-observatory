import { CORAL, FINE, Found, line, LINE, PAPER, path, Question, SKIPPED, Stored, Way } from "./marks";
import { Captioned, Picture } from "./Picture";
import { COMPARED, corners, HEIGHT, LAYERS, linksOn, outcomeOf, QUESTION, TRUE_NEAREST, VECTORS, WAY, type Point } from "./plane";

const GAP = 78;
const BOTTOM = LAYERS.length - 1;

/** A point of the plane as it lies on a layer, seen from the side. */
const onLayer = (layer: number, [x, y]: Point): Point => [4 + x * 0.78 + (HEIGHT - y) * 0.28, 4 + y * 0.4 + layer * GAP];
const at = (layer: number, vector: number) => onLayer(layer, VECTORS[vector]);

/** The graph from the side, with the way a search takes: across each layer from link to link, then down to the same vector on the next. */
export function Layers({ kind }: { kind: "hnsw" | "hnswpq" }) {
  return (
    // A vector that is met on two layers is compared once.
    <Captioned caption={kind === "hnsw" ? outcomeOf([...new Set(COMPARED.flat())]) : "The way of Graph, with a short code in place of each vector."}>
      <Picture kind={kind} signs={["question", "way", "compared", "found"]}>
        <svg viewBox="0 0 240 228" className="block w-full overflow-visible">
          {LAYERS.map((_, layer) => <path key={layer} d={`${path(corners(5).map((corner) => onLayer(layer, corner)))}Z`} fill={PAPER} stroke={FINE} strokeWidth={LINE} strokeLinejoin="round" />)}
          {LAYERS.map((_, layer) => <path key={layer} d={linksOn(layer).map(([a, b]) => line(at(layer, a), at(layer, b))).join("")} stroke={SKIPPED} strokeWidth={0.75} />)}
          {WAY.slice(0, BOTTOM).map((way, layer) => <path key={layer} d={line(at(layer, way.at(-1)!), at(layer + 1, way.at(-1)!))} stroke={CORAL} strokeWidth={LINE} strokeDasharray="3 3" />)}
          <Found d={TRUE_NEAREST.map((vector) => line(onLayer(BOTTOM, QUESTION), at(BOTTOM, vector))).join("")} />
          {LAYERS.map((vectors, layer) => (
            <g key={layer}>
              <Way through={WAY[layer].map((vector) => at(layer, vector))} />
              {vectors.map((vector) => <Stored key={vector} at={at(layer, vector)} kind={kind} compared={COMPARED[layer].includes(vector)} />)}
              <Question at={onLayer(layer, QUESTION)} faint={layer < BOTTOM} />
            </g>
          ))}
        </svg>
      </Picture>
    </Captioned>
  );
}
