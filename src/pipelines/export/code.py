"""
One file of Python that holds a pipeline, for LangChain or for LlamaIndex.

It is put together from ``parts/``: ``common.py`` has what the site does, and one file for each library what that library
does. What this pipeline does not need is left out: the lines between ``#: if`` and ``#: end`` of what it did not choose, and
then every function, constant and import that nothing uses any more.

**Nothing of a person's becomes code.** What they typed, the names of their files and the name of the pipeline are written
as Python writes a text (``repr``), on one line, and nowhere else but in one comment, in which only letters that can be
seen are left. No key is ever in it, nor an address of this server.
"""

from __future__ import annotations

import ast
import re
from functools import lru_cache
from pathlib import Path
from textwrap import dedent
from typing import Any, Dict, FrozenSet, Iterable, Iterator, List, Mapping, NamedTuple, Optional, Sequence, Set, Tuple, Type

from src.embedder import _auto_prefixes
from src.pipelines import registry
from src.pipelines.export import mapping
from src.pipelines.export.mapping import Target
from src.pipelines.spec import TYPED, Pipeline, of_the_server
from src.providers import ModelProvider
from src.providers.registry import get_provider_class

#: What the file was checked against. ``requirements-export.txt`` says the same, and the CI job "export" installs that.
PYTHON = "3.12"
PINS: Mapping[str, str] = {
    "bm25s": "0.3.17",
    "langchain": "1.7.1",
    "langchain-anthropic": "1.9.3",
    "langchain-classic": "1.1.0",
    "langchain-core": "1.9.6",
    "langchain-google-genai": "4.6.1",
    "langchain-groq": "1.2.1",
    "langchain-huggingface": "1.3.0",
    "langchain-ollama": "1.2.0",
    "langchain-openai": "1.8.11",
    "langchain-text-splitters": "1.2.0",
    "llama-index-core": "0.14.26",
    "numpy": "2.5.5",
    "openai": "3.76.1",
    "pypdf": "7.4.2",
    "PyStemmer": "3.2.1",
    "sentence-transformers": "6.3.0",
}

#: What a module that is imported comes from, where the name of the package is another one.
_PACKAGE = {
    "langchain_classic": "langchain-classic", "langchain_core": "langchain-core", "langchain_huggingface": "langchain-huggingface",
    "langchain_text_splitters": "langchain-text-splitters", "llama_index": "llama-index-core",
    "sentence_transformers": "sentence-transformers", "Stemmer": "PyStemmer",
}
#: What LangChain needs beside, to ask the chat model of each provider.
_OF_THE_PROVIDER = {
    "anthropic": "langchain-anthropic", "gemini": "langchain-google-genai", "groq": "langchain-groq", "ollama": "langchain-ollama",
    "openai": "langchain-openai", "openrouter": "langchain-openai",
}
_KEYS = {
    "anthropic": "ANTHROPIC_API_KEY", "gemini": "GOOGLE_API_KEY", "groq": "GROQ_API_KEY", "openai": "OPENAI_API_KEY",
    "openrouter": "OPENROUTER_API_KEY",
}

#: Where the code of this site is. The page has the same address: ``REPO`` in frontend/src/components/layout/SiteFooter.tsx.
SOURCE = "https://github.com/Surendra-4/rag-observatory"
#: How a file of code begins, since it holds functions of the site. Nothing else in it is about a license.
PARTS_ARE_FROM = (
    f"Parts of this file are from The RAG Observatory: {SOURCE}",
    "They stay under its license (SPDX: LicenseRef-MITNC-1.1): see the file LICENSE there.",
)

SMALL_READER = "cross-encoder/ms-marco-TinyBERT-L2-v2"
#: Models that the site knows by a shorter name than Hugging Face.
_FULL_NAMES = {"bge-small-en-v1.5": "BAAI/bge-small-en-v1.5"}
#: What the BGE models for English read in front of a question (src/embedding_models.py).
_BGE_QUESTION = "Represent this sentence for searching relevant passages: "


class Site(NamedTuple):
    """What of this server goes into a file: how it reads words and vectors, and which chat model it asks. Never a key, nor
    an address that somebody set."""

    server: Pipeline = Pipeline()  # as the site does it: one that cuts the same way reads the passages of the library
    question_prefix: Optional[str] = None  # what is set for the site's own model; None: what that model wants
    passage_prefix: Optional[str] = None
    stems: Optional[str] = "english"
    reader: str = "cross-encoder/ms-marco-MiniLM-L-6-v2"
    provider: str = "groq"
    chat_model: str = "openai/gpt-oss-120b"
    most_calls: int = 6
    most_seconds: float = 60.0

    @property
    def asks_as(self) -> Type[ModelProvider]:
        """How the site asks that chat model: a file sends it the same settings, or some models would refuse them."""
        return get_provider_class(self.provider)


def site_of(library: Any) -> Site:
    """That of the :class:`src.rag_pipeline.RAGPipeline` of this server."""
    settings, llm, plain = library.settings, getattr(library, "llm", None), Site()
    provider, model = getattr(llm, "name", None), getattr(llm, "model", None)
    known = provider in _OF_THE_PROVIDER and isinstance(model, str)
    return Site(
        server=of_the_server(settings), question_prefix=settings.embedder.query_prefix, passage_prefix=settings.embedder.passage_prefix,
        stems=settings.bm25.language if settings.bm25.use_stemmer else None, reader=settings.reranker_model,
        provider=str(provider) if known else plain.provider, chat_model=str(model) if known else plain.chat_model,
        most_calls=settings.pipelines.most_calls, most_seconds=settings.pipelines.most_seconds,
    )


def written(name: str, pipeline: Pipeline, target: Target, site: Site = Site(), files: Mapping[str, str] = {}) -> str:
    """The file. ``files``: the names of the files in ``searching.only.documents``, by their ids. One that is not in it is
    left out, since its id says nothing anywhere else."""
    values = _values(pipeline, site, files)
    needs = needed(pipeline, target, site) | ({"prefixes"} if values["site.question_prefix"] or values["site.passage_prefix"] else set())
    common, theirs = _part("common.py"), _part(f"with_{target}.py")
    held = _Held([
        _read(_only(common, needs), values=values), _read(_only(theirs, needs)),
        *_of_the_site("straight" if "steps.straight" in needs else pipeline.steps.mode),
    ])
    code = held.kept()
    head = _head(name, pipeline, target, site, held)
    return f"{head}\n\n{code}"


# --------------------------------------------------------------------------- #
# What a pipeline needs
# --------------------------------------------------------------------------- #

_OTHER_WORDS = ("question.route_by_model", "question.wordings", "question.imagined", "question.wider", "question.parts")


def needed(pipeline: Pipeline, target: Target, site: Site) -> Set[str]:
    """The names that an ``#: if`` can ask for: the options that are chosen, and what follows from them."""
    has = {option.id for option in registry.chosen(pipeline)}
    only, own = pipeline.searching.only, not pipeline.reads_the_library(site.server)
    one_of = has.intersection
    headings = own and bool(one_of({"cutting.headings", "vectors.heading_in_front", "answer.say_where_from", "steps.files_first"}))
    not_taken = registry.not_taken(site.asks_as)
    more = {
        f"provider.{site.provider}": True,
        "takes.temperature": "answer.temperature" not in not_taken, "takes.length": "answer.max_tokens" not in not_taken,
        "only.files": bool(only.documents), "only.kinds": bool(only.kinds), "only.labels": bool(only.labels),
        "only.added_after": only.added_after is not None,
        "own_passages": own,
        "cleaning": any(option.startswith("cleaning.") for option in has),
        "headings": headings,
        "narrowed": only != type(only)() or bool(one_of({"copies.exact", "copies.near"})),
        "places": headings or bool(one_of({"cutting.large", "sent.neighbours"})),
        "as_read": bool(one_of({"vectors.name_in_front", "vectors.heading_in_front"})),
        "words": bool(one_of({"searching.words", "searching.both"})),
        "vectors": bool(one_of({
            "searching.meaning", "searching.both", "cutting.meaning", "sent.nothing_below", "sent.variety", "steps.files_first",
            "steps.look_again",
        })),
        "all_vectors": bool(one_of({"sent.variety", "steps.files_first", "steps.look_again"})),
        "other_words": bool(one_of(_OTHER_WORDS)),
        "asks": bool(one_of({*_OTHER_WORDS, "second_reading.chat_model", "steps.look_again", "steps.step_by_step", "steps.model_decides"})),
        # LangChain has a part that merges two lists by their places. It gives an order and no scores.
        "own_merge": target != "langchain" or not has >= {"searching.both", "searching.by_place"} or bool(one_of({
            "sent.variety", *_OTHER_WORDS, "steps.files_first", "steps.names", "steps.look_again", "steps.step_by_step", "steps.model_decides",
        })),
        "second_reading": pipeline.second_reading.by != "off",
        "second_reading.model": bool(one_of({"second_reading.reader", "second_reading.small_reader"})),
        "large_when_most": pipeline.cutting.large is not None and pipeline.cutting.large.swap == "most",
        "said": bool(one_of({"cutting.large", "sent.neighbours"})),
        pipeline.sent.order: True,
    }
    return has | {name for name, is_so in more.items() if is_so}


def _values(pipeline: Pipeline, site: Site, files: Mapping[str, str]) -> Dict[str, Any]:
    """What a constant is, by the path that stands beside it in ``parts/common.py``; for all other paths the setting itself."""
    model, small = pipeline.vectors.model, pipeline.second_reading.by == "small_reader"
    before, passage = _prefixes(model)
    if model == site.server.vectors.model:
        before = before if site.question_prefix is None else site.question_prefix
        passage = passage if site.passage_prefix is None else site.passage_prefix
    values = {path: pipeline.setting(path) for path in _paths()}
    return {
        **values, "vectors.model": _FULL_NAMES.get(model, model),
        "searching.only.documents": [files[doc_id] for doc_id in pipeline.searching.only.documents if doc_id in files],
        "site.question_prefix": before, "site.passage_prefix": passage, "site.reader": SMALL_READER if small else site.reader,
        "site.stems": site.stems, "site.provider": site.provider, "site.chat_model": site.chat_model,
        "site.most_calls": site.most_calls, "site.most_seconds": site.most_seconds, "site.least_room": site.asks_as.MIN_OUTPUT_TOKENS,
    }


def _prefixes(model: str) -> Tuple[str, str]:
    if re.search(r"\bbge-(small|base|large)-en\b", model, re.IGNORECASE):
        return _BGE_QUESTION, ""
    return _auto_prefixes(model)


# --------------------------------------------------------------------------- #
# The parts
# --------------------------------------------------------------------------- #

_ROOT = Path(__file__).resolve().parents[3]
_FOR_US = re.compile(r"  # type: ignore\[[a-z-]+\]$")  # said to the type checker of this project
_SETTING = re.compile(r"(?P<name>[A-Z][A-Z0-9_]*)(?:: [^=]+)? = .*?  # (?P<path>[a-z_.0-9]+): (?P<words>.+)")


def _part(name: str) -> str:
    return _source(f"src/pipelines/export/parts/{name}")


@lru_cache(maxsize=None)
def _source(path: str) -> str:
    return (_ROOT / path).read_text(encoding="utf-8")


@lru_cache(maxsize=None)
def _of_the_site(mode: str) -> Tuple[_File, ...]:
    """What the site says to the chat model, what it does to a question by rules and how it goes on in several steps, taken from
    where the site has it. So a file says and does the same, also after a change there."""
    in_steps = {f"src/pipelines/modes/{name}.py": names for name, names in _MODES[mode].items()}
    told = [_read(_renamed(_source(path), names))._replace(under=_TOLD) for path, names in _TAKEN.items()]
    return (*told, *(_read(_renamed(_source(path), names))._replace(under=_IN_STEPS) for path, names in in_steps.items()))


_TOLD = "# ---- What the chat model is told, in the words of the site ---- #"
_IN_STEPS = "# ---- How it goes on in several steps, as the site does ---- #"

#: The files of the site that a pipeline takes functions from, each with the names in it that another of them has too.
_TAKEN: Mapping[str, Mapping[str, str]] = {
    "src/prompting.py": {},
    "src/forms.py": {},
    "src/query_expansion/base.py": {},
    "src/rag_pipeline.py": {},
    "src/pipelines/question/language.py": {"_WORD": "_WORD_OF_LETTERS"},
    "src/pipelines/question/rules.py": {},
    "src/pipelines/question/rephrase.py": {"messages": "rephrasing_messages"},
    "src/pipelines/rereading/chat.py": {"messages": "sorting_messages", "RULES": "SORTING_RULES", "NOTHING": "NOTHING_TO_SORT"},
}


_SHARED: Mapping[str, Mapping[str, str]] = {"__init__": {}}
_ASKING: Mapping[str, Mapping[str, str]] = {**_SHARED, "asking": {}}
#: The same for a way in several steps: the files beside its own that it is made of.
_MODES: Mapping[str, Mapping[str, Mapping[str, str]]] = {
    "straight": {},
    "files_first": {**_SHARED, "files_first": {"def find": "def best_files_first", "_best_first": "_the_files_by_likeness"}},
    "names": {**_SHARED, "names": {"def find": "def follow_the_names"}},
    "look_again": {**_ASKING, "look_again": {"def find": "def look_again", "RULES": "RULES_FOR_OTHER_WORDS"}},
    "step_by_step": {**_ASKING, "step_by_step": {"def find": "def step_by_step", "RULES": "RULES_FOR_A_STEP"}},
    "model_decides": {**_ASKING, "model_decides": {"def find": "def the_model_decides", "RULES": "RULES_FOR_DECIDING"}},
}


_HEADING = re.compile(r"^# -{20,} #\n# .*\n# -{20,} #\n+", re.MULTILINE)


def _renamed(source: str, names: Mapping[str, str]) -> str:
    for name, instead in names.items():
        source = re.sub(rf"(?<![\w.\"'`]){name}(?![\w\"'`])", instead, source)
    source = _HEADING.sub("", source)  # a file has headings of its own
    # What is a class of the site is any that has the same in it here, and its settings are constants.
    source = re.sub(r"\bhow: Question\b|\b(asked|straight|passages): (?:Asked|Straight|PassageSet)\b", lambda found: f"{found[1] or 'how'}: Any", source)
    source = source.replace("weakref.ref[PassageSet]", "weakref.ref[Any]")
    return source.replace("get_settings().pipelines", "SimpleNamespace(most_calls=MOST_CALLS, most_seconds=MOST_SECONDS)")


@lru_cache(maxsize=None)
def _paths() -> Tuple[str, ...]:
    return tuple(found["path"] for found in _SETTING.finditer(_part("common.py")) if not found["path"].startswith("site."))


def _only(source: str, needs: Set[str]) -> str:
    """The lines that a pipeline with these needs keeps."""
    kept: List[str] = []
    asked: List[bool] = []
    for line in source.split("\n"):
        word = line.strip()
        if word.startswith("#: if "):
            asked.append(any(
                all((name[4:] not in needs) if name.startswith("not ") else name in needs for name in each.split(" and "))
                for each in word[6:].split(" or ")
            ))
        elif word == "#: settings":
            asked.append(True)
            kept.append(line)
        elif word == "#: end":
            asked.pop()
        elif all(asked):
            kept.append(_FOR_US.sub("", line))
    assert not asked
    return "\n".join(kept)


class _Item(NamedTuple):
    """Something at the top of a file, or in the class ``Pipeline``: with the remarks above it, and the names it is made of."""

    name: str  # "" for what is always there
    text: str
    uses: FrozenSet[str]
    is_block: bool  # a function or a class, with room around it
    banner: str = ""  # the heading in the file that it stands under


class _File(NamedTuple):
    items: List[_Item]
    methods: List[_Item]  # of the class ``Pipeline``
    about: str  # what that class says of itself
    imports: Dict[str, Tuple[str, str]]  # by the name that is used: the module, and what is imported of it ("" for the module)
    under: str = ""  # the heading that all of it stands under


def _read(source: str, values: Mapping[str, Any] = {}) -> _File:
    def constant(found: re.Match[str]) -> str:
        path = found["path"]
        shown = "" if path.startswith("site.") else f"{path}: "
        return f"{found['name']} = {_literal(values[path])}  # {shown}{found['words']}"

    source = _SETTING.sub(constant, source) if values else source
    lines, tree = source.split("\n"), ast.parse(source)
    imports: Dict[str, Tuple[str, str]] = {}
    items: List[_Item] = []
    methods: List[_Item] = []
    about = ""
    for node, item in _items(lines, tree.body, 0):
        if isinstance(node, ast.Import):
            imports.update({(one.asname or one.name): (one.name, "") for one in node.names})
        elif isinstance(node, ast.ImportFrom):
            if node.module and not node.module.startswith(("src.", "__future__")):
                imports.update({one.name: (node.module, one.name) for one in node.names})
        elif isinstance(node, ast.ClassDef) and node.name == "Pipeline":
            about = about or ast.get_docstring(node) or ""
            body = node.body[1:] if ast.get_docstring(node) else node.body
            methods += [item for _, item in _items(lines, body, node.body[0].end_lineno or 0 if body is not node.body else node.lineno)]
        elif not (isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)):
            items.append(item)
    return _File(items, methods, about, imports)


_BANNER = re.compile(r"\s*# ---- .* ---- #")


def _items(lines: Sequence[str], body: Sequence[ast.stmt], after: int) -> Iterator[Tuple[ast.stmt, _Item]]:
    """Each statement with the remarks right above it. ``after``: the line that they begin behind."""
    banner = ""
    for node in body:
        first = min([node.lineno, *(one.lineno for one in getattr(node, "decorator_list", []))]) - 1
        above = lines[after:first]
        banner = next((line for line in reversed(above) if _BANNER.fullmatch(line)), banner)
        start = first
        while start > after and lines[start - 1].lstrip().startswith("#") and not lines[start - 1].lstrip().startswith("#: settings") \
                and not _BANNER.fullmatch(lines[start - 1]):
            start -= 1
        after = node.end_lineno or node.lineno
        # A remark on the same line belongs to it, and one alone in its paragraph to nothing that can be left out.
        alone = [line for line in above[:start - first or None] if line.lstrip().startswith("# ") and not _BANNER.fullmatch(line)]
        text = "\n".join(line.replace("#: ", "# ", 1) if line.lstrip().startswith("#: ") else line for line in lines[start:after])
        if alone:
            text = "\n".join([*alone, "", text])
        is_block = isinstance(node, (ast.FunctionDef, ast.ClassDef, ast.AsyncFunctionDef))
        yield node, _Item(_name_of(node), text, _names_in(text), is_block, banner)


def _name_of(node: ast.stmt) -> str:
    if isinstance(node, (ast.FunctionDef, ast.ClassDef)):
        return node.name
    if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
        return node.targets[0].id
    if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Tuple):  # two at once: they go by the first
        return ast.unparse(node.targets[0]).strip("()")
    return node.target.id if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) else ""


@lru_cache(maxsize=4096)  # most parts are the same from one pipeline to the next, and this is the slow part
def _names_in(text: str) -> FrozenSet[str]:
    """The names that something uses. ``.name`` is one too, since a method is called so."""
    nodes = list(ast.walk(ast.parse(dedent(text))))
    return frozenset(one.id for one in nodes if isinstance(one, ast.Name)) | {f".{one.attr}" for one in nodes if isinstance(one, ast.Attribute)}


# --------------------------------------------------------------------------- #
# Only what is used
# --------------------------------------------------------------------------- #

#: What a person calls themselves, or the library does.
_CALLED = {"main", ".ask", ".as_retriever", ".as_query_engine", ".__init__"}


class _Held:
    """All parts together, and what of them the pipeline uses."""

    def __init__(self, files: Sequence[_File]) -> None:
        self.files = files
        self.used = set(_CALLED)
        self.imports: Dict[str, Tuple[str, str]] = {}
        for file in files:
            self.imports.update(file.imports)
        before = 0
        while before != len(self.used):
            before = len(self.used)
            for item in self._items():
                self.used |= item.uses
            if any(self._is_used(f".{method.name}") for file in files for method in file.methods):
                self.used |= {"Pipeline"}

    def _is_used(self, name: str) -> bool:
        return any(one.strip() in self.used for one in name.split(","))

    def _items(self) -> Iterator[_Item]:
        for file in self.files:
            yield from (item for item in file.items if self._is_used(item.name))
            yield from self._methods(file)

    def _methods(self, file: _File) -> List[_Item]:
        return [method for method in file.methods if self._is_used(f".{method.name}")]

    def kept(self) -> str:
        common, theirs, *others = self.files
        last = [item for item in common.items if item.name in ("main", "")]  # what runs it comes at the end
        first = [item for item in common.items if self._is_used(item.name) and item not in last]
        helpers = [item._replace(banner=file.under) for file in others for item in file.items if item.name and self._is_used(item.name)]
        classes = [item for item in theirs.items if self._is_used(item.name)]
        methods = [*self._methods(theirs)[:1], *self._methods(common), *self._methods(theirs)[1:]]
        whole = f'class Pipeline:\n    """{common.about}"""\n\n{_together(methods, 1)}'
        at = next((n for n, item in enumerate(classes) if item.name in ("Passages", "Engine")), len(classes))
        pipeline = _Item("Pipeline", whole, frozenset(), True, "# ---- All of it ---- #")
        items = [*first, *helpers, *(item._replace(banner="") for item in classes[:at]), pipeline, *classes[at:], *last]
        return f"{self._import_lines()}\n\n{_together(items, 2)}\n"

    def _import_lines(self) -> str:
        modules: Dict[str, Set[str]] = {}
        for name, (module, of_it) in self.imports.items():
            if name in self.used:
                modules.setdefault(module, set()).add(of_it)
        standard = [module for module in modules if module.partition(".")[0] not in _THIRD_PARTY]
        groups = ["from __future__ import annotations"]
        for group in (standard, [module for module in modules if module not in standard]):
            plain = [f"import {module}" + (" as np" if module == "numpy" else "") for module in group if "" in modules[module]]
            parts = [(module, sorted(modules[module] - {""}, key=_as_ruff_sorts)) for module in group if modules[module] - {""}]
            lines = sorted(plain, key=str.lower) + [_import_line(*part) for part in sorted(parts, key=lambda part: part[0].lower())]
            groups += ["\n".join(lines)] if lines else []
        return "\n\n".join(groups)

    def packages(self) -> Set[str]:
        modules = {module.partition(".")[0] for name, (module, _) in self.imports.items() if name in self.used}
        return {_PACKAGE.get(module, module) for module in modules & _THIRD_PARTY}


_THIRD_PARTY = {
    "bm25s", "langchain", "langchain_classic", "langchain_core", "langchain_huggingface", "langchain_text_splitters",
    "llama_index", "numpy", "openai", "pypdf", "sentence_transformers", "Stemmer",
}


def _as_ruff_sorts(name: str) -> Tuple[int, str]:
    return (0 if name.isupper() and len(name) > 1 else 1 if name[0].isupper() else 2, name)


def _import_line(module: str, names: Sequence[str]) -> str:
    line = f"from {module} import {', '.join(names)}"
    return line if len(line) <= 127 else f"from {module} import (\n    " + ",\n    ".join(names) + ",\n)"


def _together(items: Iterable[_Item], room: int) -> str:
    """The items, one below the other, each group under its heading."""
    parts: List[str] = []
    before: Optional[_Item] = None
    for item in items:
        changed = bool(item.banner) and (before is None or item.banner != before.banner)
        if before is not None:
            parts.append("\n" * (1 + room if changed or item.is_block or before.is_block else 1))
        parts.append(f"{item.banner}\n" + "\n" * room + item.text if changed else item.text)
        before = item
    return "".join(parts)


# --------------------------------------------------------------------------- #
# The words at the top
# --------------------------------------------------------------------------- #


def _literal(value: Any) -> str:
    """``value`` as Python writes it, on one line and in letters that can be seen."""
    if isinstance(value, dict):
        return "{" + ", ".join(f"{_literal(key)}: {_literal(one)}" for key, one in value.items()) + "}"
    if isinstance(value, (list, tuple)):
        return "[" + ", ".join(map(_literal, value)) + "]"
    as_text = repr(value)
    if isinstance(value, str) and "\"" not in value:  # as the rest of the file writes texts
        return "\"" + as_text[1:-1] + "\"" if as_text[0] == "'" else as_text
    return as_text


def _seen(text: str) -> str:
    """Of a text that goes into a remark: on one line, without anything that could end it or hide in it."""
    return " ".join("".join(c if c.isprintable() else " " for c in text).split())[:100]


def _head(name: str, pipeline: Pipeline, target: Target, site: Site, held: _Held) -> str:
    library = {"langchain": "LangChain", "llamaindex": "LlamaIndex"}[target]
    packages = held.packages() | ({_OF_THE_PROVIDER[site.provider]} if target == "langchain" else set())
    packages |= {"sentence-transformers"} if "langchain-huggingface" in packages else set()  # it is imported there
    pinned = " ".join(f"{package}=={PINS[package]}" for package in sorted(packages, key=str.lower))
    key = _KEYS.get(site.provider) if target == "langchain" or site.provider not in ("anthropic", "gemini") else None
    lines = [
        *PARTS_ARE_FROM, "",
        f"{_seen(name)}: answers questions from your own files, with {library}.", "",
        "Made with the RAG Observatory, https://ragobservatory.com", "",
        f"Checked with Python {PYTHON} and these versions. Other ones may need changes.", "",
        *(f"    {line}" for line in _folded(f"pip install {pinned}", 116)), "",
    ]
    lines += [f"    export {key}=...  (a key of your own; it is read from there and stands nowhere in this file)"] if key else []
    lines += [
        "    python THIS_FILE.py FOLDER \"A question\"", "",
        f"What each choice of the pipeline is here. same: a part of {library} does it, and does what the site does. own: a function",
        "in this file does it, and does what the site does. near: it comes close, and what differs is said below it.", "",
    ]
    for option_id, how in mapping.of(pipeline, target).items():
        option, row = registry.BY_ID[option_id], mapping.ROWS[option_id]
        lines.append(f"  {how.status:<5} {row.name} ({option_id})" + (f": {how.by}" if how.by else ""))
        settings = [f"{path} = {_literal(pipeline.setting(path))}" for path in option.reads if path not in TYPED]
        lines += [f"          {', '.join(settings)}"] if settings else []
        lines += [f"        {line}" for line in _folded(how.says, 110)] if how.says else []
    return "\n".join(f"# {line}".rstrip() for line in lines)


def _folded(text: str, width: int) -> List[str]:
    lines = [""]
    for word in text.split():
        if lines[-1] and len(lines[-1]) + 1 + len(word) > width:
            lines[-1] += " \\" if text.startswith("pip ") else ""
            lines.append("    " if text.startswith("pip ") else "")
        lines[-1] += word if not lines[-1].strip() else f" {word}"
    return lines
