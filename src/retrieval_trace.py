"""
What one search did, in two forms.

:class:`RetrievalTrace` is the summary: queries, counts, stages and timings. The
server keeps it for the list of recent searches.

:class:`Steps` is everything, for the person who asked and wants to see it: each
ranking with its passages and scores, the prompt as it was sent, how the answer
ended. It goes back with the response and is kept nowhere.
"""

from __future__ import annotations

import copy
import json
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple
from uuid import uuid4

from src.providers.base import ChatNote, NoAnswerError

# What someone else's search shows: how it ran, never what it was about. A
# list of what to keep rather than of what to take out, so a field added to
# ``to_dict`` later stays hidden until someone decides it says nothing about
# the question or the passages.
_HOW_IT_RAN = (
    "expanded_queries_count", "hyde_documents_count", "strategies_used", "expansion_errors_count",
    "expansion_latency_ms", "fused_pool_size", "fusion_latency_ms", "reranker_used",
    "rerank_input_size", "rerank_output_size", "rerank_latency_ms", "final_result_count",
    "total_latency_ms", "from_cache",
)
# Of each strategy: its label ("bm25:variant_2") is made from a number, not from the wording.
_STRATEGY_HOW_IT_RAN = ("label", "modality", "candidate_count", "latency_ms")


@dataclass
class StrategyCandidates:
    """What one strategy (e.g. one query variant on one modality) came to."""

    label: str                                 # e.g. "vector:original", "bm25:variant_2", "vector:hyde_0"
    modality: str                              # "vector" | "bm25"
    source_query: str                          # the query or HyDE doc used
    candidate_count: int
    latency_ms: float


@dataclass
class RetrievalTrace:
    """All structured signals from a single retrieval call."""

    original_query: str = ""
    sanitized_query: str = ""

    # Expansion stage
    expanded_queries: List[str] = field(default_factory=list)
    hyde_documents: List[str] = field(default_factory=list)
    strategies_used: List[str] = field(default_factory=list)
    expansion_errors: List[str] = field(default_factory=list)
    expansion_latency_ms: float = 0.0

    # Retrieval stage
    per_strategy: List[StrategyCandidates] = field(default_factory=list)
    fused_pool: List[Dict[str, Any]] = field(default_factory=list)
    fusion_latency_ms: float = 0.0  # of every merge: one for each phrasing, and one of them all

    # Rerank stage (only populated if reranker active)
    reranker_used: bool = False
    rerank_input_size: int = 0
    rerank_output_size: int = 0
    rerank_latency_ms: float = 0.0

    # Final
    final_results: List[Dict[str, Any]] = field(default_factory=list)
    total_latency_ms: float = 0.0

    from_cache: bool = False
    # Counters of the whole server's cache, not of this search. Kept for code
    # in this process; never sent out, because a member who reads the hits
    # learns whether someone else has a passage.
    cache_stats: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self, *, timings: bool = True) -> Dict[str, Any]:
        """JSON-friendly summary for the traces endpoint and dashboard.

        A member gets it back with their own search, so it says nothing about
        the rest of the server. ``timings=False`` leaves out every ``*_ms``
        field: what the server's clock says is for the admin.
        """
        summary = {
            "original_query": self.original_query,
            "sanitized_query": self.sanitized_query,
            "expanded_queries": list(self.expanded_queries),
            "expanded_queries_count": len(self.expanded_queries),
            "hyde_documents_count": len(self.hyde_documents),
            "strategies_used": list(self.strategies_used),
            "expansion_errors": list(self.expansion_errors),
            "expansion_errors_count": len(self.expansion_errors),
            "expansion_latency_ms": self.expansion_latency_ms,
            "per_strategy": [
                {
                    "label": s.label,
                    "modality": s.modality,
                    "source_query": s.source_query,
                    "candidate_count": s.candidate_count,
                    "latency_ms": s.latency_ms,
                }
                for s in self.per_strategy
            ],
            "fused_pool_size": len(self.fused_pool),
            "fusion_latency_ms": self.fusion_latency_ms,
            "reranker_used": self.reranker_used,
            "rerank_input_size": self.rerank_input_size,
            "rerank_output_size": self.rerank_output_size,
            "rerank_latency_ms": self.rerank_latency_ms,
            "final_result_count": len(self.final_results),
            "total_latency_ms": self.total_latency_ms,
            "from_cache": self.from_cache,
        }
        return summary if timings else _without_timings(summary)


@dataclass(frozen=True)
class RecordedTrace:
    """A finished search as the list of recent ones keeps it.

    ``owner`` is the account that searched, ``None`` for a search made without
    one. It decides who may read the text, and is never sent anywhere.
    ``id`` is made up, so it says nothing about the search or who made it.
    """

    owner: Optional[str]
    trace: Dict[str, Any]  # ``RetrievalTrace.to_dict()``
    id: str = field(default_factory=lambda: uuid4().hex)

    def seen_by(self, reader: Optional[str], *, open_server: bool) -> Dict[str, Any]:
        """This search as ``reader`` may see it.

        In full when it was their own, or on a server without sign-in, whose one
        user is trusted with everything. Otherwise only how it ran, marked
        ``someone_else``. A search made without an account is nobody's own, so
        with sign-in required nobody reads its text.
        """
        if open_server or (self.owner is not None and self.owner == reader):
            return {"id": self.id, **self.trace, "someone_else": False}
        return {
            "id": self.id,
            **{key: self.trace[key] for key in _HOW_IT_RAN if key in self.trace},
            "per_strategy": [
                {key: s[key] for key in _STRATEGY_HOW_IT_RAN if key in s} for s in self.trace.get("per_strategy", [])
            ],
            "someone_else": True,
        }


#: How much of a passage the steps carry at most. ``chars`` says how long it is in full.
STEP_PASSAGE_CHARS = 2000
#: The most that the steps of a search take as JSON. A serverless host sends 4.5 MB in one
#: answer, and an error in place of a longer one. The passages found come next to the steps
#: (RESULTS_BYTES in routes/search.py), so do the prompt and, with every setting at its
#: most, 0.4 MB of a trace: together 3.5 MB, which leaves a megabyte to spare. A full hosted
#: server (3,000 passages) needs 1.8 MB of it for what is always whole; where more are
#: stored, a search in the most words there can be finds 5,400, and those need 2.5 MB.
STEPS_BYTES = 2_000_000
#: The same for the messages to the chat model, which hold those passages whole.
PROMPT_BYTES = 300_000

# What each step holds until it has run, besides ``ran`` and ``reason``. One that
# runs fills in what it did, so no step and no key is ever left out. One key is only
# there when there is something to say: ``left_out`` of the meaning search, the number
# of files it passed over because another embedding model made their vectors. Through a
# pipeline that has the chat model sort the passages there is one more, ``problem`` of the
# second reading: why it did not, in a sentence. And a mode can search more than once. The merge and the second reading are
# then those of one search, the last that found something, and ``of_search`` says which: its number among the ``rounds``.
_STEPS: Dict[str, Dict[str, Any]] = {
    "restated": {"method": None, "problem": None, "model": None, "messages": [], "reply": None, "latency_ms": None},
    "reworded": {"methods": [], "model": None, "phrasings": [], "imagined_answers": [], "errors": [], "latency_ms": None},
    "word_search": {"candidates": 0, "lists": []},
    "meaning_search": {
        "candidates": 0, "model": None, "method": None, "index_name": None, "question_vector": None, "lists": [],
    },
    "merge": {"rrf_k": 0, "passages": [], "kept": 0, "latency_ms": None},
    "second_reading": {"model": None, "query": None, "passages": [], "kept": 0, "latency_ms": None},
    "sent_on": {"k": 0, "passages": []},
    "prompt": {"provider": None, "provider_label": None, "model": None, "messages": [], "settings": {}},
    "answer": {"ended": None, "message": None, "stop_reason": None, "model": None, "tokens": None},
}

# Three more, for a question that goes through a pipeline (src/pipelines/run.py). They are always there then, and say
# ``ran: false`` with the reason "not_chosen" where the pipeline does not ask for them. Without a pipeline they are not
# there at all.
_OF_A_PIPELINE: Dict[str, Dict[str, Any]] = {
    # Which passages were searched. ``by``: what left some out, each with its ``setting`` ("searching.only.kinds",
    # "copies.exact") and the ``count`` of passages. ``searched`` of ``of`` that the asker may read. ``not_made``, only there
    # when there are any: the files that the pipeline has no passages of yet, so that they were not searched.
    "narrowed": {"by": [], "searched": None, "of": None},
    # What became of the best passages before they were sent. ``by`` as above ("sent.variety"). Each passage: its
    # ``chunk_id``, its ``rank`` in the prompt, and ``sent``: "passage", "large" or "neighbours", with ``chars``.
    "chosen": {"by": [], "characters": 0, "passages": []},
    # The searches of a mode, each with the ``question`` it looked for, ``why`` it did, and how many ``new`` passages it
    # brought. ``calls``: those that count, also one that was not waited for to the end. ``stopped``: "done", "calls",
    # "seconds", "no_fit", when a reply was none that could be used, "not_now", when the chat model had no call left for now,
    # or "failed", when it gave none.
    "rounds": {"mode": None, "rounds": [], "calls": 0, "stopped": None, "latency_ms": None},
}


class Steps:
    """Every step of one search and of the answer written from it, for the
    person who asked.

    The pipeline fills it in while it works, from the very lists it goes on
    with. It holds the question, the passages and the prompt themselves, so it
    lives as long as the request: never log, cache or store it.

    A step that has not run gives its ``reason``. Until the search knows better,
    that is that there is nothing to read.
    """

    def __init__(self, question: str, known: Mapping[str, Dict[str, Any]], *, through_a_pipeline: bool = False):
        """``known`` is what there is to say about a step whether or not it runs."""
        self.asked = self.searched = question
        self.total_latency_ms: Optional[float] = None
        self._passages: Dict[str, Dict[str, Any]] = {}
        self._steps = {
            step: {"ran": False, "reason": "nothing_to_read", **copy.deepcopy(empty), **known.get(step, {})}
            for step, empty in _STEPS.items()
        }
        self._of_a_pipeline = tuple(_OF_A_PIPELINE) if through_a_pipeline else ()
        for step in self._of_a_pipeline:
            self._steps[step] = {
                "ran": False, "reason": "not_chosen", **copy.deepcopy(_OF_A_PIPELINE[step]), **known.get(step, {}),
            }

    def ran(self, step: str, **did: Any) -> None:
        self._steps[step].update(ran=True, reason=None, **did)

    def did_not_run(self, reason: str, *steps: str, **did: Any) -> None:
        for step in steps:
            self._steps[step].update(reason=reason, **did)

    def found(
        self, label: str, query: str, hits: Iterable[Tuple[str, str, Optional[Dict[str, Any]], float]],
        latency_ms: float, **how: Any,
    ) -> None:
        """One search's ranking, best first: chunk id, text, metadata and score of each passage."""
        step = "word_search" if label.startswith("bm25:") else "meaning_search"
        ranking = []
        for chunk_id, text, metadata, score in hits:
            ranking.append((chunk_id, score))
            meta = metadata or {}
            self._passages.setdefault(chunk_id, {
                "doc_id": meta.get("document_id"),
                **{key: meta.get(key) for key in ("document_name", "chunk_index", "page_number")},
                "text": text[:STEP_PASSAGE_CHARS],
                "chars": len(text),
            })
        found = {"label": label, "query": query, "passages": _ranked(ranking), "latency_ms": latency_ms}
        self.ran(step, lists=[*self._steps[step]["lists"], found], **how)

    def merged(self, fused: Sequence[Dict[str, Any]], rrf_k: int, latency_ms: float) -> None:
        """The whole merged ranking, from ``rrf_with_ranks``.

        With rewording each phrasing's two lists are merged before all of them
        are: the last merge is the one that counts, and the times add up.
        """
        if not fused:
            self.did_not_run("nothing_found", "merge")
            return
        passages = _ranked((entry["item"], float(entry["score"])) for entry in fused)
        for passage, entry in zip(passages, fused):
            passage["ranks"] = entry["ranks"]
        self.ran(
            "merge", rrf_k=rrf_k, passages=passages, latency_ms=(self._steps["merge"]["latency_ms"] or 0.0) + latency_ms,
        )

    def read_again(self, query: str, ranked: Sequence[Dict[str, Any]], kept: int, latency_ms: float) -> None:
        """The reranker's ranking of every passage it read."""
        if not ranked:
            self.did_not_run("nothing_found", "second_reading")
            return
        self.ran(
            "second_reading", query=query, kept=kept, latency_ms=latency_ms,
            passages=_ranked((r["chunk_id"], r["rerank_score"]) for r in ranked),
        )

    def sent_on(self, results: Sequence[Dict[str, Any]], merge_kept: int) -> None:
        """The passages the search ended with, and how many of the merged ones went on to get there:
        no more than the second reading read, which leaves the last of very many out."""
        read = self._steps["second_reading"]
        self._steps["merge"]["kept"] = min(merge_kept, len(read["passages"])) if read["ran"] else merge_kept
        if results:
            self.ran("sent_on", passages=[{"chunk_id": r["chunk_id"], "rank": rank} for rank, r in enumerate(results, 1)])
        else:
            self.did_not_run("nothing_found", "sent_on", "prompt", "answer")

    def prompted(self, llm: Any, note: ChatNote) -> None:
        """What the chat model was given to answer from."""
        self._steps["prompt"].update(provider=llm.name, provider_label=llm.capabilities.label, model=llm.model)
        if note.messages:
            self.ran("prompt", messages=_shown(note.messages), settings=note.settings)
        else:
            self.did_not_run("not_sent", "prompt")

    def answered(self, llm: Any, note: ChatNote, text: str, cut_short: bool) -> None:
        """How the answer ended, once it has."""
        error, message = note.error, None if note.error is None else str(note.error)
        if not note.messages:
            self.did_not_run("not_sent", "answer")
            self._steps["answer"]["message"] = message
            return
        if isinstance(error, NoAnswerError):
            ended = "declined" if error.declined else "empty"
        elif error is not None:
            ended = "failed"
        elif not text.strip():
            ended, message = "empty", f"{llm.capabilities.label} returned an empty answer."
        else:
            ended = "cut_short" if cut_short else "complete"
        self.ran(
            "answer", ended=ended, message=message, stop_reason=note.stop_reason, model=note.model,
            tokens={part: note.tokens.get(part) for part in ("prompt", "answer", "thinking")} if note.tokens else None,
        )

    def part(self, *steps: str) -> Dict[str, Any]:
        return {step: self._steps[step] for step in steps}

    def to_dict(self, *, timings: bool) -> Dict[str, Any]:
        """The steps of the search as JSON; those of the answer are ``part("prompt", "answer")``.

        ``timings=False`` leaves out every ``*_ms`` field and says so, for the
        same reason as in :meth:`RetrievalTrace.to_dict`. A search in many words can
        find thousands of passages: each then comes with less of its text, and of a
        very long name, so that all of them take :data:`STEPS_BYTES`. What each step
        found, its order and its scores are always whole.
        """
        steps = {
            "timings": "exact" if timings else "withheld",
            "total_latency_ms": self.total_latency_ms,
            "question": {"asked": self.asked, "searched": self.searched, **self.part("restated", "reworded")},
            **self.part("word_search", "meaning_search", "merge", "second_reading", "sent_on", *self._of_a_pipeline),
            "passages": self._passages,
        }
        return _fitted(steps if timings else _without_timings(steps))


def _fitted(steps: Dict[str, Any]) -> Dict[str, Any]:
    passages, over = steps["passages"], size_of(steps) - STEPS_BYTES
    if over <= 0:
        return steps
    room = sum(size_of(passage["document_name"]) + size_of(passage["text"]) for passage in passages.values()) - over
    share = max(room, 0) // len(passages)

    def within_share(passage: Dict[str, Any]) -> Dict[str, Any]:
        name = passage["document_name"] and short_name(passage["document_name"], share // 2)
        return {**passage, "document_name": name, "text": start_of(passage["text"], share - size_of(name))}

    return {**steps, "passages": {chunk_id: within_share(passage) for chunk_id, passage in passages.items()}}


def _shown(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The messages as they were sent. Where they take more than :data:`PROMPT_BYTES`,
    the one that holds the passages comes as its beginning, and ``chars`` says how long
    it was. The others are short: a question and what is read of a conversation have limits."""
    if size_of(messages) <= PROMPT_BYTES:
        return messages
    longest = max(messages, key=lambda message: len(message["content"]))
    cut = {**longest, "content": "", "chars": len(longest["content"])}
    shown = [cut if message is longest else message for message in messages]
    cut["content"] = start_of(longest["content"], PROMPT_BYTES - size_of(shown))
    return shown


def size_of(value: Any) -> int:
    """How many bytes ``value`` takes as JSON."""
    return len(json.dumps(value, ensure_ascii=False).encode("utf-8", "surrogatepass"))


def start_of(text: str, size: int) -> str:
    """The beginning of ``text``, as much of it as takes at most ``size`` bytes as JSON."""
    while text and (takes := size_of(text)) > size:
        text = text[: max(len(text) * size // takes, 0)]
    return text


def short_name(name: str, size: int) -> str:
    """``name``, or as much of its beginning as takes at most ``size`` bytes as JSON with "…" after it."""
    return name if size_of(name) <= size else start_of(name, max(size - 3, 0)) + "…"


def _ranked(scores: Iterable[Tuple[str, float]]) -> List[Dict[str, Any]]:
    return [{"chunk_id": chunk_id, "rank": rank, "score": score} for rank, (chunk_id, score) in enumerate(scores, 1)]


def _without_timings(value: Any) -> Any:
    """``value`` with every ``*_ms`` key taken out, at any depth."""
    if isinstance(value, dict):
        return {k: _without_timings(v) for k, v in value.items() if not k.endswith("_ms")}
    if isinstance(value, list):
        return [_without_timings(v) for v in value]
    return value
