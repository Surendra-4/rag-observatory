"""Named vector indexes: FAISS recipes, registry, lifecycle, benchmarking, compatibility."""

from src.indexing.benchmark import benchmark_recipes, evaluate_store, exact_neighbors
from src.indexing.compatibility import Action, CompatibilityReport, Severity, check_compatibility
from src.indexing.manager import IndexManager
from src.indexing.profile import IndexProfile
from src.indexing.recipes import (
    RECIPES,
    SEARCH_SETTINGS,
    RecipeError,
    build_factory_string,
    estimate,
    list_recipes,
    resolve_params,
    validate_recipe,
)
from src.indexing.registry import IndexBusyError, IndexRegistry, IndexRegistryError, validate_index_name

__all__ = [
    "Action",
    "CompatibilityReport",
    "IndexBusyError",
    "IndexManager",
    "IndexProfile",
    "IndexRegistry",
    "IndexRegistryError",
    "RECIPES",
    "RecipeError",
    "SEARCH_SETTINGS",
    "Severity",
    "benchmark_recipes",
    "build_factory_string",
    "check_compatibility",
    "estimate",
    "evaluate_store",
    "exact_neighbors",
    "list_recipes",
    "resolve_params",
    "validate_index_name",
    "validate_recipe",
]
