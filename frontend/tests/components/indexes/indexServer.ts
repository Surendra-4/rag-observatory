import type { ServerRecipe } from "@/components/indexes/serverRecipes";
import type { ServerJob } from "@/components/indexes/useServerJob";
import type { IndexProfile } from "@/lib/api/types";
import { json, standInForFetch, type Sent } from "../../unit/studyServer";

type Param = ServerRecipe["params"][number];

const param = (name: string, label: string, usual: number, minimum: number, maximum: number, description: string): Param => ({
  name, label, kind: "int", default: usual, minimum, maximum, description, group: "",
});

const M = param("M", "HNSW neighbors (M)", 32, 4, 128, "Graph connectivity.");
const EFC = param("efConstruction", "efConstruction", 200, 8, 1000, "Build-time search depth.");
const EFS = param("efSearch", "efSearch", 64, 1, 1000, "Query-time search depth.");
const NLIST = param("nlist", "IVF lists (nlist)", 100, 1, 65536, "Number of Voronoi cells.");
const NPROBE = param("nprobe", "IVF probes (nprobe)", 8, 1, 4096, "Cells scanned per query.");
const PQ_M = param("pq_m", "PQ sub-quantizers (m)", 8, 1, 96, "Vector is split into m sub-vectors.");
const NBITS = param("pq_nbits", "PQ bits (nbits)", 8, 1, 16, "Bits per sub-quantizer code.");

const of = (id: string, label: string, mode: "basic" | "advanced", description: string, params: Param[], latency_class = "fast", training_cost = "none"): ServerRecipe => ({
  id, label, mode, description, params, latency_class, training_cost, requires_training: training_cost !== "none", unavailable: "",
});

/** Eight of the recipes in src/indexing/recipes.py, one of each sort the page treats in its own way. */
export const RECIPES: ServerRecipe[] = [
  of("flat", "Flat (exact)", "basic", "Brute-force exact search.", [], "exact"),
  of("hnsw", "HNSW (graph ANN)", "basic", "Graph-based approximate search.", [M, EFC, EFS]),
  of("ivf", "IVF-Flat (clustered)", "basic", "Partitions vectors into nlist cells.", [NLIST, NPROBE], "medium", "light"),
  of("pq", "PQ (compressed)", "basic", "Compresses vectors to m codes.", [PQ_M, NBITS], "medium", "moderate"),
  of("ivf_pq", "IVF-PQ (clustered + compressed)", "advanced", "IVF plus PQ.", [NLIST, NPROBE, PQ_M, NBITS], "fast", "moderate"),
  of("hnsw_pq", "HNSW-PQ (graph + compressed)", "advanced", "HNSW graph over PQ-compressed vectors.", [M, { ...EFC, default: 40, description: "With few sub-quantizers keep it below 2 x M." }, EFS, PQ_M, NBITS], "fast", "moderate"),
  of("index_refine_flat", "PQ + Refine-Flat (re-ranked)", "advanced", "PQ, then exact re-ranking.", [PQ_M, NBITS, param("k_factor", "Candidates per result (k_factor)", 4, 1, 100, "The codes pick this many passages for each result asked for, and the full vectors choose among them.")], "medium", "moderate"),
  of("multi_d_adc", "Multi-D-ADC (IVF-PQ, ADC scan)", "advanced", "The same index as IVF-PQ at 8 bits.", [NLIST, NPROBE, PQ_M], "fast", "moderate"),
];

export const recipe = (id: string): ServerRecipe => RECIPES.find((one) => one.id === id)!;

export const profile = (name: string, index_type: string, more: Partial<IndexProfile> = {}) => ({
  name, index_type, backend: "faiss", embedding_model: "all-MiniLM-L6-v2", embedding_provider: "sentence_transformers", vector_dimension: 384, build_params: {}, search_params: {},
  chunk_size: 500, chunk_overlap: 50, normalize: true, num_vectors: 3000, metrics: {}, created_at: Date.now() / 1000, description: "", ...more,
// The type still has `last_used`, which no server sends any more.
} as IndexProfile);

/** A full server's index tools, by the rules of src/api/routes/indexes.py. What a test changes here, the page sees with its next request. */
export class IndexServer {
  hosted = false;
  passages = 3000;
  recipes = RECIPES;
  indexes: IndexProfile[] = [];
  active: string | null = null;
  problem: string | null = null;
  /** 1 where the files of a deleted index cannot be removed. */
  notCleaned = 0;
  /** Newest first. */
  jobs: Array<ServerJob & { type: string }> = [];
  /** Answers that take the place of the usual ones: "POST /indexes/small/switch". */
  instead = new Map<string, () => Response | Promise<Response>>();
  readonly sent: Sent[];

  constructor() {
    this.sent = standInForFetch((sent) => this.answer(sent));
  }

  /** What was asked for by this method on a path that ends like this. */
  asked(method: string, end: string): Sent[] {
    return this.sent.filter((sent) => sent.method === method && sent.path.endsWith(end));
  }

  job(type: string, label: string, more: Partial<ServerJob> = {}): ServerJob {
    const job = { id: `job_${this.jobs.length + 1}`, type, label, status: "running" as const, progress: 0, message: "", result: null, error: null, ...more };
    this.jobs.unshift(job);
    return job;
  }

  private answer({ method, path, query, body }: Sent): Response | object | Promise<Response> {
    const short = path.replace("/api/v1", "");
    const instead = this.instead.get(`${method} ${short}`);
    if (instead) return instead();
    const [, room, name, action] = short.split("/");
    if (short === "/study/setup") return { hosted: this.hosted, left_out: this.hosted ? [{ step: "server_indexes", why: "This server has no disk of its own." }] : [] };
    if (short === "/status") return { hosted: this.hosted, chunks_indexed: this.passages, embedder_dimension: 384, embedder_model: "all-MiniLM-L6-v2", vector_store_backend: "chromadb" };
    if (room === "jobs") {
      if (!name) return { jobs: this.jobs.filter(({ type }) => type === query.get("type")).slice(0, Number(query.get("limit"))) };
      const job = this.jobs.find(({ id }) => id === name);
      return job ? { job } : json({ code: "not_found", message: `No such job: ${name}` }, 404);
    }
    if (short === "/indexes/recipes") return { recipes: this.recipes };
    if (short === "/indexes/recipes/validate") {
      const { recipe: id, params } = body as { recipe: string; params: Record<string, number> };
      return {
        validation: {
          ok: true, recipe: id, factory_string: `${id}:${JSON.stringify(params)}`, resolved_params: params, errors: [], warnings: [],
          estimate: { memory_bytes: 5_242_880, bytes_per_vector: 1, training_cost: "none", latency_class: "fast", needs_training: false, min_training_points: null },
        },
      };
    }
    if (short === "/indexes/benchmark") return { job_id: this.job("index_benchmark", "Benchmark recipes").id };
    if (short === "/indexes/activate-default") { this.active = null; return { active: null }; }
    if (short === "/indexes" && method === "POST") return { job_id: this.job("index_build", `Build index ${(body as { name: string }).name}`).id };
    if (short === "/indexes") return { indexes: this.indexes, problem: this.problem, active: this.active };
    if (action === "switch") { this.active = name; return { active: name }; }
    if (method === "DELETE") { this.indexes = this.indexes.filter((index) => index.name !== name); return { index_name: name, not_cleaned: this.notCleaned }; }
    return json({ code: "not_found", message: `Nothing at ${method} ${path}` }, 404);
  }
}
