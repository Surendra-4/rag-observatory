"""
A question through a pipeline.

:func:`search` takes it from the words to the passages that are sent, and fills in the steps as it goes. :func:`through`
puts that in the place of the library for one request, so that the routes for asking and searching go through a pipeline
without knowing it.

**What may be read comes first.** The library is read once, and what the asker may read is worked out from the very state
that is searched. The mask that comes of it is made smaller by the pipeline and never larger, and no passage outside it
is in what comes back, whatever a stage does.

**A pipeline as the site does it gives what the site gives.** Where a pipeline changes nothing about the files, it reads
the library's own passages and has the library make the vector of the question. Only the search is written anew. One thing
can differ: which of several passages with the very same score comes first. Here that is settled (:mod:`src.pipelines.searching.look`),
and in the library's own search it hangs on the processor.

A stage that asks the chat model can come away without a reply (``contracts.NO_REPLY``): no call is left for now, the
question has had all of its own, the provider fails, there is no model. That ends the stage and not the search, which goes on
with what it has. Rewording and sorting say why themselves, and the steps pass it on.
"""

from __future__ import annotations

import time
from contextlib import contextmanager
from typing import Any, Dict, Iterator, List, Literal, Mapping, NamedTuple, Optional, Sequence, Tuple, cast

import numpy as np

from src.cache.keys import cache_partition
from src.db.session import session_scope
from src.hybrid_retriever import build_result
from src.pipelines import answering, make, registry, sets, store
from src.pipelines.contracts import (
    MEANING,
    NO_REPLY,
    WORDS,
    Asked,
    Desk,
    Enough,
    Found,
    Hit,
    NotNow,
    NotRead,
    NotThereYet,
    Outcome,
    PassageSet,
    Purpose,
    Refused,
    Rephrased,
    Reply,
    Sending,
    Spending,
    Vectorise,
)
from src.pipelines.registry import BY_ID
from src.pipelines.spec import Only, Pipeline
from src.rag_pipeline import RAGPipeline
from src.retrieval_trace import RetrievalTrace, Steps, StrategyCandidates

NOT_MADE = (
    "This pipeline cuts your files in its own way, and those passages are not made yet. Make them in Build first, then ask again."
)
#: What an answer says when a pipeline sends nothing, though there are files to read.
NOTHING_LEFT = "None of your passages is one that this pipeline searches: it looks only in some files, kinds, labels, dates or years."
NOTHING_NEAR = "Nothing in your files is close enough to this question for this pipeline, so the chat model was not asked."
NO_SEARCH_NEEDED = "This does not read like a question to your files, so nothing was searched. Ask about something that is in them."


def search(
    library: Any, pipeline: Pipeline, question: str, *, viewer: Any, desk: Desk,
    document_ids: Optional[Sequence[str]] = None, k: Optional[int] = None, steps: Optional[Any] = None,
) -> Outcome:
    """``contracts.Search``. Raises :class:`Refused` for a pipeline that cannot be used here, or whose passages are not made."""
    return _Search(library, pipeline, viewer, desk, document_ids, k, steps).run(question)


def through(library: Any, chosen: Any, user: Any, spending: Optional[Spending]) -> Any:
    """``contracts.Through``."""
    user_id = None if user is None else user.id
    if isinstance(chosen, Pipeline):
        make.refuse_other_files(library, user_id, chosen)
        return _Through(library, chosen, spending)
    with session_scope() as db:
        return _Through(library, store.one(db, user_id, chosen).pipeline, spending)


# --------------------------------------------------------------------------- #
# The search
# --------------------------------------------------------------------------- #


class _OfTheLibrary:
    """The library's own model as a ``Vectorise``. The vector of a question is the one that today's search takes."""

    def __init__(self, library: Any, viewer: Any) -> None:
        self._library, self._viewer = library, viewer
        self.model, self.numbers = library.embedder.model_name, int(library.embedder.dimension)

    def __call__(self, texts: Sequence[str], *, of: Literal["passage", "question"] = "passage") -> np.ndarray:
        if of == "question":
            rows = self._library.embed_queries(self._viewer, texts)
        else:
            with cache_partition(self._viewer if isinstance(self._viewer, str) else None):
                rows = self._library.embedder.encode(list(texts), show_progress=False, input_type="passage")
        return np.asarray(rows, dtype=np.float32).reshape(-1, self.numbers)


class _CountedDesk:
    """The desk as the stages get it. It holds every question to the bounds of one, also where the desk behind it has none of a
    question's: a run measures what the same question would get in Ask. And it notes what the steps say of a mode's calls."""

    def __init__(self, desk: Optional[Desk], bounds: Any) -> None:
        self._desk, self._until = desk, time.monotonic() + bounds.most_seconds
        self._left = bounds.most_calls - 1  # one is kept for the answer
        self.stopped: Dict[str, Optional[str]] = {}  # by what the call was for: why there was no reply to the last one

    def ask(
        self, purpose: Purpose, system: str, user: str, *, form: Optional[Mapping[str, Any]] = None,
        max_tokens: int = 512, temperature: float = 0.2,
    ) -> Reply:
        try:
            if self._desk is None:
                raise NotThereYet("Asking the chat model from a pipeline")
            if self._left < 1 or time.monotonic() > self._until:
                raise Enough()
            self._left -= 1
            reply = self._desk.ask(purpose, system, user, form=form, max_tokens=max_tokens, temperature=temperature)
        except NO_REPLY as exc:
            if isinstance(exc, Refused):  # nobody was asked
                self._left += 1
            if isinstance(exc, Enough):
                self.stopped[purpose] = "seconds" if time.monotonic() > self._until else "calls"
            else:
                self.stopped[purpose] = "not_now" if isinstance(exc, NotNow) else "failed"
            raise
        self.stopped[purpose] = "no_fit" if form is not None and reply.form is None else None
        return reply

    def left(self, purpose: Purpose) -> Optional[int]:
        return None if self._desk is None else self._desk.left(purpose)

    def counted(self, purpose: Purpose) -> int:
        return 0 if self._desk is None else self._desk.counted(purpose)


class _List(NamedTuple):
    """One search for one text."""

    label: str  # "vector:original", as in the steps
    hits: List[Hit]


class _Search:
    def __init__(
        self, library: Any, pipeline: Pipeline, viewer: Any, desk: Optional[Desk], document_ids: Optional[Sequence[str]],
        k: Optional[int], steps: Optional[Steps],
    ) -> None:
        self.of_the_library = store.reads_the_library(library, pipeline)
        for problem in store.problems(library, pipeline, self.of_the_library):
            raise Refused(problem.message, code="cannot_be_used", details={"field": problem.field})
        self.library, self.pipeline, self.viewer, self.steps = library, pipeline, viewer, steps
        self.desk = _CountedDesk(desk, library.settings.pipelines)
        self.key = pipeline.set_key()
        self.k = pipeline.sent.count if k is None else k
        # How many the request asks for goes before what the pipeline says, also where that goes by characters.
        self.sent = pipeline.sent if k is None else pipeline.sent.model_copy(update={"count": k, "characters": None})
        # As today: neither search stops before there are as many as are sent.
        self.searching = pipeline.searching.model_copy(update={"shortlist": max(pipeline.searching.shortlist, self.k)})
        self.trace = RetrievalTrace()
        self.stages: Dict[str, float] = {}
        self.notice: Optional[str] = None  # why nothing was found, for the person who asked
        self.live = library._library  # read once: everything below goes by this and nothing else
        self.passages, self.vectorise = self._read_from()
        may_read = self.live.readable(viewer, document_ids, sign_in_required=library.settings.auth.required)
        self.may_read = self.passages.rows(may_read)
        self.first: Optional[str] = None  # the question itself, as a mode gets it: the others are the mode's own
        self.said: Optional[Rephrased] = None  # what became of it, from the one call it may take
        self.searches = 0  # how many were made: more than one only in a mode
        self.held: Dict[str, int] = {}  # which of them the steps "merge" and "second_reading" are of, by its number
        self.went_on = 0  # how many of the merged passages of the last one did
        self.vectors: Dict[str, np.ndarray] = {}
        self.scores: Dict[int, float] = {}  # those of the merged list, by the passage; then what a second reading says
        self.read_again: Dict[int, float] = {}

    def _read_from(self) -> Tuple[PassageSet, Vectorise]:
        """The passages that the pipeline searches, and the model that made their vectors."""
        held = sets.sets_of(self.library)
        if self.live.retriever is None or self.of_the_library:
            may_read = self.live.readable(self.viewer, sign_in_required=self.library.settings.auth.required)
            return held.of_the_library(self.library, self.live, self.viewer, may_read), _OfTheLibrary(self.library, self.viewer)
        made = held.made(self.library, self.live, self.viewer, self.pipeline) if isinstance(self.viewer, str) else None
        if made is None or (made.missing and not len(made)):
            raise Refused(NOT_MADE, code="not_made", status=409)
        return made, registry.VECTORISE()(self.pipeline.vectors.model)

    @contextmanager
    def _timed(self, stage: str) -> Iterator[None]:
        begun = time.perf_counter()
        try:
            yield
        finally:
            self.stages[stage] = self.stages.get(stage, 0.0) + (time.perf_counter() - begun) * 1000

    def run(self, question: str) -> Outcome:
        begun = time.perf_counter()
        self.trace.original_query = question
        if self.steps is not None:
            for way, step in ((MEANING, "meaning_search"), (WORDS, "word_search")):
                if way not in self._ways:
                    self.steps.did_not_run("not_chosen", step)
        with self._timed("question"):
            searched = self.first = self._tidied(question)
        with self._timed("copies"):
            self.rows = self._narrowed(searched)
        if self.rows.any():
            found = self._found(searched)
        else:
            found = Found([], [])
            self.notice = self.notice or (NOTHING_LEFT if self.may_read.any() else None)
        # The last word on what may be read, whatever a stage or a mode gave.
        sending = [one for one in found.sending if all(self.may_read[row] for row in (one.row, *one.rows))]
        found = found._replace(hits=[hit for hit in found.hits if self.rows[hit.row]], sending=sending)
        if found.hits and not sending:
            self.notice = NOTHING_NEAR
        hits = {hit.row: hit for hit in found.hits}
        results = [self._result(one, hits.get(one.row)) for one in sending]
        self.trace.sanitized_query = searched
        self.trace.final_results, self.trace.total_latency_ms = results, (time.perf_counter() - begun) * 1000
        if self.steps is not None:
            if self.rows.any():
                self._note_what_was_sent(found, results)
            self.steps.searched, self.steps.total_latency_ms = searched, self.trace.total_latency_ms
        return Outcome(searched, results, found, self.passages, self.stages)

    # ---- Before the search ---- #

    def _tidied(self, question: str) -> str:
        said = self.pipeline.question
        if said.clean_up:
            question = BY_ID["question.clean_up"].load()(question, said)
        if said.abbreviations:
            question = BY_ID["question.abbreviations"].load()(question, said)
        return question

    def _narrowed(self, question: str) -> np.ndarray:
        """Which passages are searched: of those that may be read, what the pipeline leaves."""
        rows, by = self.may_read, []
        only = self.pipeline.searching.only
        for name in Only.model_fields:
            value = getattr(only, name)
            if value in (None, []):
                continue
            fewer = rows & self.passages.rows(None, Only().model_copy(update={name: value}))
            by.append({"setting": f"searching.only.{name}", "count": int(rows.sum() - fewer.sum())})
            rows = fewer
        copies = self.pipeline.copies
        for name, per_cent in (("exact", 100 if copies.exact else None), ("near", copies.near)):
            if per_cent is None:
                continue
            fewer = rows & BY_ID[f"copies.{name}"].load()(self.passages, rows, per_cent)
            by.append({"setting": f"copies.{name}", "count": int(rows.sum() - fewer.sum())})
            rows = fewer
        if self.pipeline.question.route == "rules" and rows.any():
            route = BY_ID["question.route_by_rules"].load()(question, self.passages, rows)
            fewer = rows
            if not route.search:
                self.notice, fewer = NO_SEARCH_NEEDED, np.zeros_like(rows)
            elif route.documents is not None:
                fewer = rows & np.isin(self.passages.documents, list(route.documents))
            by.append({"setting": "question.route", "count": int(rows.sum() - fewer.sum())})
            rows = fewer
        if self.steps is not None:
            did: Dict[str, Any] = {"searched": int(rows.sum()), "of": int(self.may_read.sum())}
            unmade = len(self.passages.missing) if self._has_its_own_set else 0
            if unmade:  # only there when there is something to say, as ``left_out`` of the meaning search
                did["not_made"] = unmade
            if by or unmade:
                self.steps.ran("narrowed", by=by, **did)
        return rows

    @property
    def _has_its_own_set(self) -> bool:
        return not isinstance(self.vectorise, _OfTheLibrary)

    # ---- The search itself, and the modes that call it ---- #

    def _found(self, question: str) -> Found:
        mode = self.pipeline.steps.mode
        if mode == "straight":
            return self._straight(question)
        asked = Asked(
            question=question, pipeline=self.pipeline.model_copy(update={"sent": self.sent, "searching": self.searching}),
            passages=self.passages, rows=self.rows, vectorise=self.vectorise, desk=self.desk, hosted=store.is_hosted(self.library),
        )
        begun, inside = time.perf_counter(), dict(self.stages)
        try:
            found = BY_ID[f"steps.{mode}"].load()(asked, self._straight)
        except NO_REPLY:  # it should have gone on with what it had
            found = self._straight(question)
        whole = (time.perf_counter() - begun) * 1000
        self.stages["steps"] = max(0.0, whole - sum(self.stages.values()) + sum(inside.values()))
        if self.steps is not None:
            self.steps.ran(
                "rounds", mode=mode, rounds=[each._asdict() for each in found.rounds], calls=self.desk.counted("steps"),
                stopped=found.stopped or self.desk.stopped.get("steps") or "done", latency_ms=whole,
            )
            if self.searches > 1:
                for step, number in self.held.items():
                    self.steps.ran(step, of_search=number)
        return found

    def _straight(self, question: str, rows: Optional[np.ndarray] = None) -> Found:
        """``contracts.Straight``: every stage but the mode."""
        rows = self.rows if rows is None else self.rows & rows
        if question != self.first:
            question = self._tidied(question)
        with self._timed("question"):
            said = self._rephrased(question)
        if not said.search:
            self.notice = NO_SEARCH_NEEDED
            return Found([], [])
        self.searches += 1
        with self._timed("searching"):
            hits = self._merged(question, said, rows)
        with self._timed("second_reading"):
            hits, read = self._read(question, hits)
        with self._timed("sent"):
            # A second reading has scores of another kind. What it did not read comes after, and is not sent.
            sending = self._choose(question, hits[:read] if read else hits)
        if hits:
            self.went_on = read or len(sending)
        return Found(hits, sending)

    def _rephrased(self, question: str) -> Rephrased:
        """One call for all that the pipeline wants of it, and only for the question itself: a mode words its own."""
        said, chosen = self.pipeline.question, []
        for name, method in (("wordings", "multi_query"), ("imagined", "hyde"), ("wider", "wider"), ("parts", "parts")):
            if getattr(said, name):
                chosen.append(method)
        if not chosen and said.route != "model":
            if self.steps is not None:
                self.steps.did_not_run("switched_off", "reworded")
            return Rephrased()
        if question != self.first:
            if self.said is None and self.steps is not None:  # a mode that words its searches itself
                self.steps.did_not_run("not_chosen", "reworded")
            return Rephrased()
        if self.said is not None:
            return self.said
        begun = time.perf_counter()
        made: Rephrased = BY_ID["question.wordings"].load()(question, said, self.desk)
        ms = (time.perf_counter() - begun) * 1000
        chosen = [] if made.problem else chosen  # as today: only what worked is named
        phrasings = [question, *made.wordings, *made.parts, *([made.wider] if made.wider else [])]
        errors = [made.problem] if made.problem else []
        self.trace.expanded_queries, self.trace.hyde_documents = phrasings, list(made.imagined)
        self.trace.strategies_used, self.trace.expansion_errors, self.trace.expansion_latency_ms = chosen, errors, ms
        if self.steps is not None:
            self.steps.ran(
                "reworded", methods=chosen, phrasings=phrasings, imagined_answers=list(made.imagined), errors=errors,
                model=self.library.llm.model, latency_ms=ms,
            )
        self.said = made
        return made

    def _merged(self, question: str, said: Rephrased, rows: np.ndarray) -> List[Hit]:
        """The searches for each phrasing, merged into one ranking. Of several phrasings the points add up, as if all their
        lists had been merged at once. A mode can search more than once, also for the same words, so from the second search on
        its number is in the name of each of its lists: "round_2", "round_2_variant_1"."""
        later = f"round_{self.searches}_" if self.searches > 1 else ""
        texts = [(later[:-1] or ("original" if question == self.first else "round_1"), question)]
        texts += [(f"{later}variant_{n}", text) for n, text in enumerate(said.wordings, 1)]
        texts += [(f"{later}part_{n}", text) for n, text in enumerate(said.parts, 1)]
        texts += [(f"{later}wider", said.wider)] if said.wider else []
        imagined = [(f"{later}hyde_{n}", text) for n, text in enumerate(said.imagined)]
        lists: List[_List] = []
        merged: List[List[Hit]] = []
        merging = 0.0
        for name, text in [*texts, *imagined]:
            # An imagined answer stands in for the vector of the question: its words are made up.
            ways = self._ways if (name, text) not in imagined else self._ways[:1]
            found = {way: self._look(way, name, text, rows) for way in ways}
            begun = time.perf_counter()
            merged.append(BY_ID[f"searching.by_{self.searching.merge}"].load()(found, self.searching))
            merging += (time.perf_counter() - begun) * 1000
            lists += [_List(f"{way}:{name}", hits) for way, hits in found.items()]
        begun = time.perf_counter()
        hits = merged[0] if len(merged) == 1 else _added_up(merged, lists)
        merging += (time.perf_counter() - begun) * 1000
        self.trace.fusion_latency_ms += merging
        self.scores.update({hit.row: hit.score for hit in hits})
        self.trace.fused_pool = self._shown(hits[:self.k])
        if self.steps is not None and (hits or self.searches == 1):  # a later one that finds nothing leaves what was found before
            self.held["merge"] = self.searches
            ranks: Dict[int, Dict[str, int]] = {}
            for one in lists:
                for place, hit in enumerate(one.hits, 1):
                    ranks.setdefault(hit.row, {})[one.label] = place
            fused = [{"item": self._id(hit.row), "score": hit.score, "ranks": ranks.get(hit.row, {})} for hit in hits]
            self.steps.merged(fused, self.searching.constant, merging)
        return hits

    def _shown(self, pool: Sequence[Hit]) -> List[Dict[str, Any]]:
        """What went on from the merge, for the summary of the search, which counts it."""
        return [{"chunk_id": self._id(hit.row)} for hit in pool]

    @property
    def _ways(self) -> List[str]:
        return {"both": [MEANING, WORDS], "words": [WORDS], "meaning": [MEANING]}[self.searching.by]

    def _look(self, way: str, name: str, text: str, rows: np.ndarray) -> List[Hit]:
        begun = time.perf_counter()
        how: Dict[str, Any] = {"candidates": self.searching.shortlist}
        if way == MEANING:
            vector = self._vector(text)
            if self.passages.missing:  # a passage without a vector is alike to nothing, and still would be in the list
                rows = rows & self.passages.vectors.any(axis=1)
            how["method"] = "scan"
            if name in ("original", "round_1"):  # what was searched for first
                how["question_vector"] = {"text": text, **self._packed(vector)}
            left_out = 0 if self._has_its_own_set else len(self.passages.missing)
            if left_out:
                how["left_out"] = left_out
        else:
            vector = np.zeros(self.vectorise.numbers, dtype=np.float32)
        looks = BY_ID["searching.meaning" if way == MEANING else "searching.words"].load()
        hits = looks(self.passages, text, vector, rows, self.searching)
        ms = (time.perf_counter() - begun) * 1000
        self.trace.per_strategy.append(StrategyCandidates(f"{way}:{name}", way, text, len(hits), ms))
        if self.steps is not None:
            shown = [(self._id(hit.row), self.passages.texts[hit.row], self._metadata(hit.row), hit.score) for hit in hits]
            self.steps.found(f"{way}:{name}", text, shown, ms, **how)
        return hits

    def _vector(self, text: str) -> np.ndarray:
        if text not in self.vectors:
            self.vectors[text] = self.vectorise([text], of="question")[0]
        return self.vectors[text]

    def _packed(self, vector: np.ndarray) -> Dict[str, Any]:
        packed = self.library.packed([vector])
        return {**packed, "model": self.vectorise.model, "dimension": self.vectorise.numbers}

    def _read(self, question: str, hits: List[Hit]) -> Tuple[List[Hit], int]:
        """The best of ``hits`` in the order of a second reading, the others after them, and how many were read."""
        chosen = self.pipeline.second_reading
        if chosen.by == "off":
            if self.steps is not None:
                self.steps.did_not_run("not_installed" if self.library.reranker_missing else "switched_off", "second_reading")
            return hits, 0
        option = BY_ID[f"second_reading.{chosen.by}"]
        # As today: as many are read as are sent, if those are more. A small server has a bound for that.
        most = dict(option.most_hosted).get("second_reading.reads") if store.is_hosted(self.library) else None
        reads = max(chosen.reads, self.k)
        chosen = chosen.model_copy(update={"reads": reads if most is None else min(reads, most)})
        begun = time.perf_counter()
        if chosen.by == "reader":
            self.library._get_reranker()  # the site's own, if that is turned on: a pipeline then takes it, and loads no second
        read: List[Hit] = option.load()(question, hits, self.passages, chosen, self.desk) if hits else []
        if isinstance(read, NotRead):  # the merged order stands
            if self.steps is not None:
                if "second_reading" in self.held:  # of an earlier search, which was read
                    self.steps.ran("second_reading", problem=read.problem)
                else:
                    self.steps.did_not_run("not_sent", "second_reading", problem=read.problem)
            return hits, 0
        ms = (time.perf_counter() - begun) * 1000
        here = {hit.row: hit.score for hit in read}
        self.read_again.update(here)
        self.trace.fused_pool = self._shown(hits[:chosen.reads])
        self.trace.reranker_used, self.trace.rerank_latency_ms = True, ms
        self.trace.rerank_input_size, self.trace.rerank_output_size = min(len(hits), chosen.reads), min(len(read), self.k)
        if self.steps is not None and (read or "second_reading" not in self.held):
            if read:
                self.held["second_reading"] = self.searches
            ranked = [{"chunk_id": self._id(hit.row), "rerank_score": hit.score} for hit in read]
            self.steps.read_again(question, ranked, kept=min(len(read), self.k), latency_ms=ms)
        return [*read, *(hit for hit in hits if hit.row not in here)], len(read)

    def _choose(self, question: str, hits: List[Hit]) -> List[Sending]:
        # How near a passage is to the question only its vector says. No other setting needs it.
        near = self._vector(question) if self.sent.nothing_below else None
        return BY_ID["sent.count"].load()(hits, self.passages, self.may_read, self.sent, self.pipeline.cutting, near)

    # ---- What comes back ---- #

    def _id(self, row: int) -> str:
        """The id of a passage: the library's, or in a set of its own that of :func:`sets.own_id`."""
        facts = self.passages.facts[row]
        return facts.get("chunk_id") or sets.own_id(self.key, self.passages.documents[row], facts["index"], self.passages.texts[row])

    def _metadata(self, row: int) -> Dict[str, Any]:
        facts, doc_id = self.passages.facts[row], self.passages.documents[row]
        if facts.get("chunk_id"):
            return self.live.by_chunk_id[facts["chunk_id"]]["metadata"]
        under = {"heading": " > ".join(self.passages.headings[row])} if self.passages.headings[row] else {}
        return {
            "document_id": doc_id, "document_name": self.live.documents[doc_id]["document_name"], "source_path": None,
            "page_number": self.passages.pages[row], "chunk_index": facts["index"], "chunk_id": self._id(row),
            "added_at": self.live.documents[doc_id]["added_at"], **under,
        }

    def _result(self, one: Sending, hit: Optional[Hit]) -> Dict[str, Any]:
        """As ``RAGPipeline.search`` gives it. ``text`` is what is sent."""
        ranks: Mapping[str, int] = {} if hit is None else hit.ranks
        result = build_result(
            one.text, self._id(one.row), self._metadata(one.row), score=self.scores.get(one.row, 0.0),
            vector_rank=ranks.get(MEANING), bm25_rank=ranks.get(WORDS),
        )
        return {**result, "rerank_score": self.read_again[one.row]} if one.row in self.read_again else result

    def _note_what_was_sent(self, found: Found, results: List[Dict[str, Any]]) -> None:
        assert self.steps is not None
        self.steps.sent_on(results, merge_kept=self.went_on if self.searches > 1 else len(self.read_again) or len(results))
        sent, larges = self.sent, self.pipeline.cutting.large is not None

        def how(one: Sending) -> str:
            large = int(self.passages.large_of[one.row])
            if larges and large >= 0 and one.text == self.passages.larges[large]:
                return "large"
            return "passage" if one.text == self.passages.texts[one.row] else "neighbours"

        ways = [how(one) for one in found.sending]
        ranked = [hit.row for hit in found.hits]
        rows = [one.row for one in found.sending]
        moved = sum(row != other for row, other in zip(rows, ranked))
        did = {
            "sent.characters": len(rows) if sent.characters is not None else None,
            "sent.nothing_below": max(0, min(len(ranked), self.k) - len(rows)) if sent.nothing_below is not None else None,
            "sent.variety": sum(row not in ranked[:len(rows)] for row in rows) if sent.variety is not None else None,
            "sent.neighbours": ways.count("neighbours") if sent.neighbours else None,
            "cutting.large": ways.count("large") if larges else None,
            "sent.order": moved if sent.order != "best_first" else None,
        }
        by = [{"setting": setting, "count": count} for setting, count in did.items() if count is not None]
        if by and results:
            self.steps.ran("chosen", by=by, characters=sum(len(one.text) for one in found.sending), passages=[
                {"chunk_id": self._id(one.row), "rank": rank, "sent": way, "chars": len(one.text)}
                for rank, (one, way) in enumerate(zip(found.sending, ways), 1)
            ])


def _added_up(merged: Sequence[Sequence[Hit]], lists: Sequence[_List]) -> List[Hit]:
    """One ranking of the passages in several, by the sum of their points. Of equals the one that a search found first comes
    first, as in ``src/rrf.py``."""
    points: Dict[int, float] = {}
    ranks: Dict[int, Mapping[str, int]] = {}
    for each in merged:
        for hit in each:
            points[hit.row] = points.get(hit.row, 0.0) + hit.score
            ranks.setdefault(hit.row, hit.ranks)
    seen = {row: place for place, row in enumerate(dict.fromkeys(hit.row for one in lists for hit in one.hits))}
    return [Hit(row, points[row], ranks[row]) for row in sorted(points, key=lambda row: (-points[row], seen.get(row, len(seen))))]


# --------------------------------------------------------------------------- #
# In the place of the library, for one request
# --------------------------------------------------------------------------- #


class _ItsModel:
    """The chat model of the server, told what the pipeline says of an answer. Its temperature and length count, whatever
    is asked for."""

    def __init__(self, llm: Any, through: _Through) -> None:
        self._llm, self._through = llm, through

    def __getattr__(self, name: str) -> Any:
        return getattr(self._llm, name)

    def generate(self, prompt: str, context: Optional[Sequence[str]] = None, **how: Any) -> Any:
        return self._llm.generate(**self._told(prompt, context, how))

    def stream_generate(self, prompt: str, context: Optional[Sequence[str]] = None, **how: Any) -> Any:
        return self._llm.stream_generate(**self._told(prompt, context, how))

    def _told(self, prompt: str, context: Optional[Sequence[str]], how: Dict[str, Any]) -> Dict[str, Any]:
        answer = self._through.pipeline.answer
        added = answering.instruct(answer)
        return {
            **how, "prompt": f"{prompt}\n\n{added}" if added else prompt, "context": self._through.with_its_places(context),
            "max_tokens": answer.max_tokens, "temperature": answer.temperature,
        }


class _Through:
    """Stands in for ``library`` in one request. What is not here is the library's own."""

    def __init__(self, library: Any, pipeline: Pipeline, spending: Optional[Spending]) -> None:
        self._library, self.pipeline, self._spending = library, pipeline, spending
        self._last: Optional[Tuple[_Search, Outcome]] = None

    def __getattr__(self, name: str) -> Any:
        return getattr(self._library, name)

    @property
    def llm(self) -> Any:
        return _ItsModel(self._library.llm, self)

    @property
    def library_notice(self) -> Optional[str]:
        """Why there is nothing to answer from: the library's reason or, after a search that sent nothing, the pipeline's."""
        return self._library.library_notice or (self._last[0].notice if self._last else None)

    def with_its_places(self, context: Optional[Sequence[str]]) -> Optional[Sequence[str]]:
        """What is sent, each passage with where it is from in front, if the pipeline says so. The sources that a person
        sees stay the words of the file."""
        if not context or self._last is None or not self.pipeline.answer.say_where_from:
            return context
        outcome = self._last[1]
        if len(outcome.found.sending) != len(context):  # not the passages of that search
            return context
        places = [answering.say_where_from(outcome.passages, one) for one in outcome.found.sending]
        return [f"{place}\n{text}" if place else text for place, text in zip(places, context)]

    def new_steps(self, question: str, k: Optional[int] = None) -> Steps:
        said, count = self.pipeline, self.pipeline.sent.count if k is None else k
        candidates = max(said.searching.shortlist, count)
        read_by = {"reader": self._library.settings.reranker_model, "chat_model": self._library.llm.model}
        own_model = store.reads_the_library(self._library, said)
        return Steps(question, {
            "word_search": {"candidates": candidates},
            "meaning_search": {
                "candidates": candidates, "model": self._library.embedder.model_name if own_model else said.vectors.model,
            },
            "merge": {"rrf_k": said.searching.constant},
            "second_reading": {"model": self._library.settings.reranker_model if said.second_reading.by == "off"
                               else read_by.get(said.second_reading.by)},
            "sent_on": {"k": count},
        }, through_a_pipeline=True)

    def standalone_question(
        self, question: str, history: Sequence[Tuple[str, str]], steps: Optional[Steps] = None, *,
        spending: Optional[Spending] = None,
    ) -> str:
        turns = self.pipeline.question.follow_up_turns
        if history and not turns:
            if steps is not None:
                steps.did_not_run("switched_off", "restated")
            return question
        return self._library.standalone_question(question, list(history)[-turns:] if turns else history, steps, spending=spending)

    def search(
        self, query: str, k: Optional[int] = None, return_trace: bool = False, document_ids: Optional[Sequence[str]] = None,
        *, viewer: Any, steps: Optional[Steps] = None,
    ) -> Any:
        looking = _Search(self._library, self.pipeline, viewer, self._spending, document_ids, k, steps)
        outcome = looking.run(query)
        self._last = looking, outcome
        self._library._record_search_metrics(looking.trace, viewer)
        return (outcome.results, looking.trace) if return_trace else outcome.results

    def ask(self, question: str, k_docs: Optional[int] = None, **how: Any) -> Dict[str, Any]:
        """The library's own way from a question to an answer, with the search, the model and the notice of this one."""
        return RAGPipeline.ask(cast(RAGPipeline, self), question, k_docs=cast(int, k_docs), **how)
