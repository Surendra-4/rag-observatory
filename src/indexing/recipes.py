"""
FAISS index recipes — safe, validated access to FAISS's index zoo.

The brief's hard rule: *never expose raw FAISS complexity without validation.*
So this module is the single, guarded door to FAISS index construction:

1. A curated **catalog** of recipes (basic + advanced), each declaring its
   tunable parameters with types/ranges/defaults.
2. A **factory-string builder** that turns ``(recipe, params, dim)`` into a
   ``faiss.index_factory`` string.
3. A **validator** that runs static checks (PQ ``m`` must divide the dimension,
   ``nbits`` range, IVF training thresholds, …) *and* — when FAISS is present —
   confirms the string by actually constructing the (empty) index. FAISS is the
   ultimate authority on what combinations are legal, so we let it have the
   final say while still giving fast, human-readable errors first.
4. **Estimators** for memory, training cost, and a search-latency *class* so a
   non-expert can reason about a recipe before building anything.

No FAISS import at module load — it's imported lazily inside the few functions
that need it, keeping ``import src.indexing`` cheap.
"""

from __future__ import annotations

import math
import threading
from dataclasses import asdict, dataclass, field, replace
from enum import Enum
from typing import Any, Dict, List, Optional, Tuple

# --------------------------------------------------------------------------- #
# Enums
# --------------------------------------------------------------------------- #


class IndexMode(str, Enum):
    BASIC = "basic"
    ADVANCED = "advanced"


class LatencyClass(str, Enum):
    EXACT = "exact"     # brute force; correct but O(n)
    FAST = "fast"       # graph/coarse-quantized ANN
    MEDIUM = "medium"
class TrainingCost(str, Enum):
    NONE = "none"
    LIGHT = "light"
    MODERATE = "moderate"
    HEAVY = "heavy"


# --------------------------------------------------------------------------- #
# Parameter + recipe specs
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class RecipeParam:
    name: str
    label: str
    kind: str                  # "int"
    default: int
    minimum: int
    maximum: int
    description: str = ""
    # Param group for the UI: "hnsw" | "ivf" | "pq" | "opq" | "refine"
    group: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class RecipeSpec:
    id: str
    label: str
    mode: IndexMode
    requires_training: bool
    description: str
    params: List[RecipeParam] = field(default_factory=list)
    latency_class: LatencyClass = LatencyClass.FAST
    training_cost: TrainingCost = TrainingCost.NONE
    # Why this server cannot build it, in words for the person choosing. Empty when it can.
    unavailable: str = ""

    def param_defaults(self) -> Dict[str, int]:
        return {p.name: p.default for p in self.params}

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        d["mode"] = self.mode.value
        d["latency_class"] = self.latency_class.value
        d["training_cost"] = self.training_cost.value
        d["params"] = [p.to_dict() for p in self.params]
        return d


# --------------------------------------------------------------------------- #
# Reusable parameter definitions
# --------------------------------------------------------------------------- #

# Each has the name the interface gives it, and in brackets the one FAISS or this API does.
_P_M = RecipeParam("M", "Links per passage (M)", "int", 32, 4, 128,
                   "How many neighbours a new passage is linked to. More links find more and take more "
                   "memory.", "hnsw")
_P_EFC = RecipeParam("efConstruction", "Candidates while building (efConstruction)", "int", 200, 8, 1000,
                     "How many near passages are considered before a new one gets its links. More make "
                     "better links and a slower build.", "hnsw")
_P_EFS = RecipeParam("efSearch", "Candidates while searching (efSearch)", "int", 64, 1, 1000,
                     "How many of the best passages found so far a search keeps while it looks for better "
                     "ones. More find more and take longer.", "hnsw")
_P_NLIST = RecipeParam("nlist", "Cells (nlist)", "int", 100, 1, 65536,
                       "How many groups the vectors are sorted into. The square root of the number of "
                       "passages is a good start.", "ivf")
_P_NPROBE = RecipeParam("nprobe", "Cells searched (nprobe)", "int", 8, 1, 4096,
                        "How many cells a search looks into, the nearest first. More find more and take "
                        "longer.", "ivf")
_P_PQ_M = RecipeParam("pq_m", "Parts per vector (pq_m)", "int", 8, 1, 96,
                      "How many parts a vector is cut into, each of which is replaced by one code. It has "
                      "to divide the numbers of a vector evenly.", "pq")
_P_PQ_NBITS = RecipeParam("pq_nbits", "Bits per part (pq_nbits)", "int", 8, 1, 16,
                          "How long the code for one part is. 8 bits is the usual choice.", "pq")
_P_OPQ_M = RecipeParam("opq_m", "Parts the rotation is for (opq_m)", "int", 8, 1, 96,
                       "How many parts the rotation is learned for. Best the same as the parts per "
                       "vector (pq_m).", "opq")
_P_K_FACTOR = RecipeParam("k_factor", "Candidates per result (k_factor)", "int", 4, 1, 100,
                          "The codes pick this many passages for each result asked for, and the full "
                          "vectors choose among them. At 1 the recall is that of Compressed (PQ).", "refine")

# In a graph over PQ codes. A build that looks at 2 x M candidates or more thins
# each passage's links, and going by short codes only two or three of 40 are
# left: over 3,000 passages the recall fell from 0.58 to 0.45.
_P_EFC_OVER_CODES = replace(
    _P_EFC, default=40,
    description="With few parts per vector, keep this below twice the links per passage (M): from there on "
                "each passage keeps only two or three links, and searches find less.")
# And the distance between every two codes is kept in memory: 400 MB at 10 bits
# with 96 sub-quantizers, and four times that for each bit more.
_P_PQ_NBITS_IN_A_GRAPH = replace(_P_PQ_NBITS, maximum=10)


# ``faiss.index_factory`` templates, filled from a recipe's resolved params.
# "np" leaves out polysemous training: it reorders PQ codes for a filter that no
# search here turns on, and adds 20 to 30 seconds to a build of any size.
_FACTORY_TEMPLATES: Dict[str, str] = {
    "flat": "Flat",
    "hnsw": "HNSW{M}",
    "ivf": "IVF{nlist},Flat",
    "pq": "PQ{pq_m}x{pq_nbits}np",
    "ivf_pq": "IVF{nlist},PQ{pq_m}x{pq_nbits}np",
    "ivf_hnsw": "IVF{nlist}_HNSW{M},Flat",
    "hnsw_pq": "HNSW{M},PQ{pq_m}x{pq_nbits}np",
    "opq_ivf_pq": "OPQ{opq_m},IVF{nlist},PQ{pq_m}x{pq_nbits}np",
    "index_refine_flat": "PQ{pq_m}x{pq_nbits}np,RFlat",
    "multi_d_adc": "IVF{nlist},PQ{pq_m}np",
}

# What ``FAISSVectorStore`` calls the settings that are not in the factory string.
_STORE_ARGUMENTS: Dict[str, str] = {
    "M": "hnsw_m",
    "efConstruction": "hnsw_ef_construction",
    "efSearch": "hnsw_ef_search",
    "nprobe": "nprobe",
    "k_factor": "refine_k_factor",
}

# The settings a search goes by. The others shape an index when it is built.
SEARCH_SETTINGS = frozenset({"efSearch", "nprobe", "k_factor"})


# --------------------------------------------------------------------------- #
# Catalog
# --------------------------------------------------------------------------- #

# What the descriptions compare was measured on 3,170 passages with FAISS 1.16.1. Of the
# true nearest 10, HNSW found 1.00 and HNSW-PQ 0.53; IVF-PQ 0.49, 0.60 and 0.77 with 8,
# 16 and 48 parts, and OPQ-IVF-PQ 0.54, 0.66 and 0.81 in 13 to 25 times the build time;
# PQ 0.51, and 0.86 with refining. IVF-HNSW took longer than IVF over 56 cells.
RECIPES: Dict[str, RecipeSpec] = {
    "flat": RecipeSpec(
        "flat", "Exact scan (Flat)", IndexMode.BASIC, False,
        "Compares the question with every vector, so it never misses one. The "
        "others are measured against it. The right choice while there is not much "
        "to search.",
        params=[], latency_class=LatencyClass.EXACT, training_cost=TrainingCost.NONE,
    ),
    "hnsw": RecipeSpec(
        "hnsw", "Graph (HNSW)", IndexMode.BASIC, False,
        "Links each vector to others near it, and follows the links towards the "
        "question. Fast, finds nearly everything and needs no training. The links "
        "take memory on top of the vectors.",
        params=[_P_M, _P_EFC, _P_EFS],
        latency_class=LatencyClass.FAST, training_cost=TrainingCost.NONE,
    ),
    "ivf": RecipeSpec(
        "ivf", "Clusters (IVF)", IndexMode.BASIC, True,
        "Sorts the vectors into groups, called cells, and searches only the cells "
        "nearest to the question. Misses what lies in the others. Needs training.",
        params=[_P_NLIST, _P_NPROBE],
        latency_class=LatencyClass.MEDIUM, training_cost=TrainingCost.LIGHT,
    ),
    "pq": RecipeSpec(
        "pq", "Compressed (PQ)", IndexMode.BASIC, True,
        "Stores a short code in place of each vector: for each part of it, the "
        "number of the closest typical part. Takes very little memory and misses "
        "many passages. Needs training.",
        params=[_P_PQ_M, _P_PQ_NBITS],
        latency_class=LatencyClass.MEDIUM, training_cost=TrainingCost.MODERATE,
    ),
    "ivf_pq": RecipeSpec(
        "ivf_pq", "Clusters + compressed (IVF-PQ)", IndexMode.ADVANCED, True,
        "Sorts the vectors into cells and stores a short code in place of each "
        "vector. Takes little memory and searches fast. Misses what lies in the "
        "cells it skips and what the codes get wrong.",
        params=[_P_NLIST, _P_NPROBE, _P_PQ_M, _P_PQ_NBITS],
        latency_class=LatencyClass.FAST, training_cost=TrainingCost.MODERATE,
    ),
    "ivf_hnsw": RecipeSpec(
        "ivf_hnsw", "Clusters with a graph (IVF-HNSW)", IndexMode.ADVANCED, True,
        "Clusters that finds the nearest cells by following a graph, instead of "
        "comparing the question with the centre of every cell. That saves time "
        "with many thousands of cells, and gains nothing with few.",
        params=[_P_NLIST, _P_NPROBE, _P_M],
        latency_class=LatencyClass.FAST, training_cost=TrainingCost.MODERATE,
    ),
    "hnsw_pq": RecipeSpec(
        "hnsw_pq", "Graph + compressed (HNSW-PQ)", IndexMode.ADVANCED, True,
        "A graph over short codes instead of the vectors. Takes less memory for "
        "each passage than a plain graph, but a table of fixed size on top (2 MB "
        "at the usual settings), and misses far more.",
        params=[_P_M, _P_EFC_OVER_CODES, _P_EFS, _P_PQ_M, _P_PQ_NBITS_IN_A_GRAPH],
        latency_class=LatencyClass.FAST, training_cost=TrainingCost.MODERATE,
    ),
    "opq_ivf_pq": RecipeSpec(
        "opq_ivf_pq", "Clusters + compressed, rotated (OPQ-IVF-PQ)", IndexMode.ADVANCED, True,
        "Like Clusters + compressed (IVF-PQ), but turns all vectors first, so that "
        "their codes describe them more closely. Finds more with codes of the same "
        "length, and takes many times as long to build.",
        params=[_P_OPQ_M, _P_NLIST, _P_NPROBE, _P_PQ_M, _P_PQ_NBITS],
        latency_class=LatencyClass.FAST, training_cost=TrainingCost.HEAVY,
    ),
    "index_refine_flat": RecipeSpec(
        "index_refine_flat", "Compressed + re-checked (PQ + Refine-Flat)", IndexMode.ADVANCED, True,
        "Picks candidates by their short codes, then compares those again with "
        "their full vectors. That brings back most of what the codes alone miss. "
        "The full vectors are kept too, so it saves no memory.",
        params=[_P_PQ_M, _P_PQ_NBITS, _P_K_FACTOR],
        latency_class=LatencyClass.MEDIUM, training_cost=TrainingCost.MODERATE,
    ),
    "multi_d_adc": RecipeSpec(
        "multi_d_adc", "Clusters + compressed, 8 bits (Multi-D-ADC)", IndexMode.ADVANCED, True,
        "This is the same index as Clusters + compressed (IVF-PQ) at 8 bits, "
        "under another name.",
        params=[_P_NLIST, _P_NPROBE, _P_PQ_M],
        latency_class=LatencyClass.FAST, training_cost=TrainingCost.MODERATE,
    ),
}

# --------------------------------------------------------------------------- #
# Errors + validation result
# --------------------------------------------------------------------------- #


class RecipeError(ValueError):
    """Invalid recipe id or parameter set."""

    def __init__(self, message: str, *, field: Optional[str] = None):
        super().__init__(message)
        self.field = field


@dataclass
class RecipeEstimate:
    memory_bytes: int
    bytes_per_vector: float
    training_cost: str
    latency_class: str
    needs_training: bool
    # FAISS's training minimum (≈ #centroids); None when not applicable.
    min_training_points: Optional[int] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class RecipeValidation:
    ok: bool
    recipe: str
    factory_string: str
    resolved_params: Dict[str, int]
    errors: List[Dict[str, str]] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)
    estimate: Optional[RecipeEstimate] = None

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        if self.estimate is not None:
            d["estimate"] = self.estimate.to_dict()
        return d


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def get_recipe(recipe_id: str) -> RecipeSpec:
    spec = RECIPES.get(recipe_id)
    if spec is None:
        raise RecipeError(f"There is no recipe called {recipe_id!r}.", field="recipe")
    return spec


def resolve_params(recipe_id: str, params: Optional[Dict[str, Any]]) -> Dict[str, int]:
    """Merge caller params over defaults, coerced to int. Unrelated keys are
    ignored (an index built by an earlier version may list some): refusing them
    is up to :func:`validate_recipe`."""
    spec = get_recipe(recipe_id)
    resolved = spec.param_defaults()
    if params:
        labels = {p.name: p.label for p in spec.params}
        for key, value in params.items():
            if key not in labels:
                continue
            try:
                resolved[key] = int(value)
            except (TypeError, ValueError, OverflowError):  # the last for infinity, which JSON writes as 1e400
                raise RecipeError(f"{labels[key]} must be a whole number.", field=key) from None
    return resolved


def build_factory_string(recipe_id: str, params: Dict[str, int]) -> str:
    return _FACTORY_TEMPLATES[get_recipe(recipe_id).id].format(**params)


def store_arguments(recipe_id: str, params: Dict[str, int]) -> Dict[str, Any]:
    """The ``FAISSVectorStore`` arguments that give each of ``params`` its effect."""
    return {
        "index_type": recipe_id,
        "factory_string": build_factory_string(recipe_id, params),
        **{_STORE_ARGUMENTS[name]: value for name, value in params.items() if name in _STORE_ARGUMENTS},
    }


# --------------------------------------------------------------------------- #
# Static parameter validation
# --------------------------------------------------------------------------- #

# FAISS makes the table of PQ codes (2^nbits vectors) with the index, before
# there is anything in it. This is 16 bits at 1,024 dimensions.
MAX_CODEBOOK_BYTES = 2 ** 28


def _unknown_settings(spec: RecipeSpec, params: Dict[str, Any]) -> List[Dict[str, str]]:
    """An error for each of ``params`` the recipe does not have: a misspelt
    setting that is only left out passes for one that is in use."""
    known = [p.name for p in spec.params]
    return [
        {"field": name, "message": f"This recipe has no setting called {name[:40]!r}. It has {', '.join(known) or 'none'}."}
        for name in params if name not in known
    ]


def _static_param_errors(spec: RecipeSpec, p: Dict[str, int], dim: int) -> List[Dict[str, str]]:
    errors: List[Dict[str, str]] = []
    labels = {param.name: param.label for param in spec.params}

    def err(name: str, problem: str) -> None:
        errors.append({"field": name, "message": f"{labels[name]} {problem}"})

    for param in spec.params:
        if not param.minimum <= p[param.name] <= param.maximum:
            err(param.name, f"must be from {param.minimum:,} to {param.maximum:,}, not {p[param.name]:,}.")
    if errors:
        return errors  # the rules below take each value to be one a setting can have

    if "pq_nbits" in p and (4 * dim << p["pq_nbits"]) > MAX_CODEBOOK_BYTES:
        largest = (MAX_CODEBOOK_BYTES // (4 * dim)).bit_length() - 1
        err("pq_nbits", f"at {p['pq_nbits']} takes a table of {(4 * dim << p['pq_nbits']) >> 20:,} MB for vectors "
                        f"of {dim:,} numbers. Set pq_nbits to {largest} or less.")
    for name in ("pq_m", "opq_m"):
        if name in p and dim % p[name] != 0:
            fits = max(parts for parts in range(1, p[name]) if dim % parts == 0)
            err(name, f"must divide the {dim} numbers of a vector evenly, as {fits} does.")
    if "nprobe" in p and p["nprobe"] > p["nlist"]:
        err("nprobe", f"cannot be more than the number of cells, {p['nlist']:,}.")
    return errors


def _warnings(spec: RecipeSpec, p: Dict[str, int], dim: int, n_vectors: Optional[int]) -> List[str]:
    warns: List[str] = []
    if p.get("pq_nbits", 8) != 8:
        # Of 4, 6 and 10 bits: 1.8 to 2.9 times as long over 3,000 codes, 3.2 to 5.1 over 200,000.
        warns.append(
            "8 bits per part is the usual choice: FAISS takes two to five times as long to search "
            "codes of another length."
        )
    if "nlist" in p and n_vectors is not None:
        need = 39 * p["nlist"]  # FAISS's own min_points_per_centroid, below which it complains in the log
        if n_vectors < need:
            warns.append(
                f"FAISS asks for 39 passages or more for each cell to place the cells well: {need:,} for "
                f"{p['nlist']:,} cells. The library has {n_vectors:,}, so fewer cells (nlist) may find more."
            )
        if n_vectors * p["nprobe"] < 20 * p["nlist"]:  # looking at fewer than 20, searches for 10 came back short
            warns.append(
                f"A search looks at about {n_vectors * p['nprobe'] // p['nlist']} passages ({p['nprobe']:,} of "
                f"{p['nlist']:,} cells), so it can return fewer results than asked for. Search more cells "
                "(nprobe) or make fewer (nlist)."
            )
    if spec.id == "flat" and n_vectors and n_vectors > 200_000:
        warns.append(
            "An exact scan compares the question with every vector. With this many, the other kinds of index "
            "are faster."
        )
    return warns


def _training_floors(recipe_id: str, p: Dict[str, int], dim: int) -> List[Tuple[str, int]]:
    """The fewest passages each part of a recipe can be trained on, with the
    setting that decides it, or "recipe" where none does."""
    floors: List[Tuple[str, int]] = []
    if "nlist" in p:
        floors.append(("nlist", p["nlist"]))  # one per cell
    if "pq_nbits" in p:
        floors.append(("pq_nbits", 2 ** p["pq_nbits"]))  # one per code
    if recipe_id == "multi_d_adc":
        floors.append(("recipe", 256))  # its codes always have 8 bits
    if recipe_id == "opq_ivf_pq":
        # The rotation is learned with 8-bit codes of its own. And with fewer
        # passages than dimensions FAISS writes past its memory there: that
        # raises nothing, it ends the whole process.
        floors.append(("recipe", max(256, dim)))
    return floors


def _training_errors(recipe_id: str, p: Dict[str, int], dim: int, n_vectors: int) -> List[Dict[str, str]]:
    """What a library of ``n_vectors`` passages is too small to train, and the way out."""
    short = [(setting, floor) for setting, floor in _training_floors(recipe_id, p, dim) if n_vectors < floor]
    bits = n_vectors.bit_length() - 1  # the longest codes this many passages can train
    errors: List[Dict[str, str]] = []
    # Where no setting helps, only that is worth saying.
    for setting, floor in [s for s in short if s[0] == "recipe"] or short:
        if bits < 1:
            way_out = "Choose Exact scan (Flat) or Graph (HNSW), which need none"
        elif setting == "nlist":
            way_out = f"Set nlist to {n_vectors} or less"
        elif setting == "pq_nbits":
            way_out = f"Set pq_nbits to {bits} or less"
        elif recipe_id == "multi_d_adc":
            way_out = f"Choose Clusters + compressed (IVF-PQ) with pq_nbits at {bits} or less"
        else:
            way_out = "Choose Clusters + compressed (IVF-PQ), which has no rotation to learn"
        what = {
            "nlist": f" for {floor:,} cells (nlist)",
            "pq_nbits": f" for {p.get('pq_nbits')}-bit codes (pq_nbits)",
        }.get(setting, "")
        errors.append({
            "field": setting,
            "message": f"Training{what} takes at least {floor:,} passages, and the library has "
                       f"{n_vectors:,}. {way_out}, or add files.",
        })
    return errors


# --------------------------------------------------------------------------- #
# Estimation
# --------------------------------------------------------------------------- #


def estimate(recipe_id: str, params: Dict[str, int], dim: int, n_vectors: int) -> RecipeEstimate:
    """Rough analytical memory + cost estimate. Deliberately approximate —
    intended to guide a human, not to be exact."""
    spec = get_recipe(recipe_id)
    n = max(int(n_vectors), 0)
    fp = 4  # float32 bytes

    vector_bytes = dim * fp
    link_bytes = params.get("M", 32) * 2 * 4  # HNSW graph links
    code_bytes = math.ceil(params.get("pq_m", 8) * params.get("pq_nbits", 8) / 8)
    per = {
        "flat": vector_bytes,
        "hnsw": vector_bytes + link_bytes,
        "ivf": vector_bytes,
        "ivf_hnsw": vector_bytes,
        "hnsw_pq": code_bytes + link_bytes,
        "index_refine_flat": code_bytes + vector_bytes,  # refine keeps full vectors too
    }.get(recipe_id, code_bytes)
    if "nlist" in params:
        per += 16  # each passage's number, and where in which cell it lies

    total = n * per
    # Coarse-quantizer / codebook overheads.
    if "nlist" in params:
        total += params["nlist"] * dim * fp
    if recipe_id == "ivf_hnsw":
        total += params["nlist"] * link_bytes  # the graph over the cells
    if recipe_id in ("pq", "ivf_pq", "hnsw_pq", "opq_ivf_pq", "multi_d_adc", "index_refine_flat"):
        total += (2 ** params.get("pq_nbits", 8)) * dim * fp  # PQ codebook
    if recipe_id == "hnsw_pq":
        total += params["pq_m"] * 4 ** params["pq_nbits"] * fp  # the distance from every code to every other
    if recipe_id == "opq_ivf_pq":
        total += dim * dim * fp  # OPQ rotation matrix

    return RecipeEstimate(
        memory_bytes=int(total),
        bytes_per_vector=float(per),
        training_cost=spec.training_cost.value,
        latency_class=spec.latency_class.value,
        needs_training=spec.requires_training,
        min_training_points=max((floor for _, floor in _training_floors(recipe_id, params, dim)), default=None),
    )


# --------------------------------------------------------------------------- #
# Full validation (static + FAISS construction)
# --------------------------------------------------------------------------- #

# One empty index at a time, however many ask at once: see MAX_CODEBOOK_BYTES.
_constructing = threading.Lock()


def validate_recipe(
    recipe_id: str,
    params: Optional[Dict[str, Any]] = None,
    *,
    dim: int,
    n_vectors: int = 0,
    construct: bool = True,
) -> RecipeValidation:
    """Validate a recipe + params for a given dimension.

    Runs fast static checks first (clear, field-tagged messages), then — unless
    ``construct=False`` or FAISS is missing — confirms by actually building the
    empty index via ``faiss.index_factory``. Returns a structured result; it
    does not raise for invalid params (the caller inspects ``ok``)."""
    spec = get_recipe(recipe_id)
    resolved = resolve_params(recipe_id, params)
    if spec.unavailable or dim <= 0:
        return RecipeValidation(
            ok=False, recipe=recipe_id, factory_string="", resolved_params=resolved,
            errors=[{"field": "recipe", "message": spec.unavailable} if spec.unavailable
                    else {"field": "dim", "message": "A vector must have at least one number."}],
        )

    factory = build_factory_string(recipe_id, resolved)
    errors = _unknown_settings(spec, params or {}) + _static_param_errors(spec, resolved, dim)
    warnings = _warnings(spec, resolved, dim, n_vectors or None) if not errors else []

    # ``index_factory`` makes an *empty* index, so the construct check below says
    # nothing about training it, which would only fail in the background job.
    # Checked when we actually know the corpus size.
    if n_vectors > 0 and not errors:
        errors = _training_errors(recipe_id, resolved, dim, n_vectors)

    # FAISS gets the final word on legality, asked for the index the store builds:
    # some exist for L2 distance only, which is what it assumes when not told.
    if construct and not errors:
        try:
            import faiss

            with _constructing:
                faiss.index_factory(dim, factory, faiss.METRIC_INNER_PRODUCT)
        except ImportError:  # pragma: no cover - faiss always present in this env
            warnings.append("FAISS is not installed on this server, so this could not be tried out.")
        except Exception as exc:
            reason = str(exc).split("failed: ")[-1]  # after the place in FAISS's source
            errors.append({"field": "recipe",
                           "message": f"FAISS cannot make {factory} for vectors of {dim} numbers: {reason}"})

    est = estimate(recipe_id, resolved, dim, n_vectors) if not errors else None
    return RecipeValidation(
        ok=not errors, recipe=recipe_id, factory_string=factory,
        resolved_params=resolved, errors=errors, warnings=warnings, estimate=est,
    )


def list_recipes(mode: Optional[str] = None) -> List[RecipeSpec]:
    if mode is None:
        return list(RECIPES.values())
    want = IndexMode(mode)
    return [r for r in RECIPES.values() if r.mode == want]
