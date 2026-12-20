"""Background jobs: a thread-pool registry with progress, cancellation and SSE replay."""

from src.jobs.base import Job, JobCancelled, JobContext, JobFailed, JobStatus
from src.jobs.index_jobs import benchmark_recipes_job, build_index_job
from src.jobs.registry import JobRegistry

__all__ = [
    "Job",
    "JobCancelled",
    "JobContext",
    "JobFailed",
    "JobRegistry",
    "JobStatus",
    "benchmark_recipes_job",
    "build_index_job",
]
