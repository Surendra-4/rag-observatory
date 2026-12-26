"""Taking a pipeline out of the site (``src/pipelines/export``): the table of what each option becomes, the files of Python, the
file that reads back, and the route.

What an exported file finds is held against the site in ``test_pipelines_export_run.py``, with the real libraries.
"""

from __future__ import annotations

import ast
import random
import re
import subprocess
import sys
from importlib.util import find_spec
from typing import Any, Dict, List, Set

import pytest

from src.chunker import TextChunker
from src.config import PROJECT_ROOT, Settings
from src.pipelines import registry
from src.pipelines.export import code, mapping
from src.pipelines.export.file import written as as_a_file
from src.pipelines.export.parts import __file__ as PARTS
from src.pipelines.spec import TYPED, Pipeline
from tests.pipelines.made_up import TEXTS, pipelines

BOTH = mapping.TARGETS
RANDOM = list(pipelines(1, 100))


def choosing(option: registry.Option) -> Pipeline:
    """A pipeline that chooses this option and, as far as that can be, nothing else."""
    if option.when is None:
        return Pipeline()
    values: Dict[str, Any] = {
        "cleaning.repeated_lines": 60, "cleaning.hide": ["email", "phone"], "searching.only.names_year": 2024, "cutting.large": {"size": 1500}, "copies.near": 90,
        "question.abbreviations": {"BGB": "Bürgerliches Gesetzbuch"}, "question.wordings": 3, "question.imagined": 2, "question.parts": 3,
        "sent.characters": 3000, "sent.nothing_below": 0.25, "sent.variety": 0.6, "sent.neighbours": 1, "answer.add": "Be short.",
    }
    when, value = option.when, option.when.value
    if when.how == "other":
        value = "intfloat/e5-small"
    elif when.how == "has":
        value = [value]
    elif when.how == "set":
        value = values.get(when.setting, Pipeline().setting(when.setting) or True)
    body: Dict[str, Any] = {}
    *path, name = when.setting.split(".")
    holds = body
    for part in path:
        holds = holds.setdefault(part, {})
    holds[name] = value
    pipeline = Pipeline.model_validate(body)
    assert when.holds_for(pipeline), option.id
    return pipeline


ALONE = [(option.id, choosing(option)) for option in registry.OPTIONS]
EACH = [*ALONE, *((f"random {n}", pipeline) for n, pipeline in enumerate(RANDOM))]


# ---- The table ---- #


def test_every_option_has_a_row_for_both_and_no_row_is_left_over():
    assert mapping.without_a_row() == []
    assert set(mapping.ROWS) == set(registry.BY_ID)


@pytest.mark.parametrize("target", BOTH)
def test_what_is_only_near_says_what_differs_and_nothing_else_does(target):
    for option_id, row in mapping.ROWS.items():
        how = getattr(row, target)
        assert how.status in ("same", "near", "own"), option_id
        assert bool(how.says) == (how.status == "near"), option_id
        assert how.by or how.status != "same", option_id  # which part does it
        assert not how.says or how.says.endswith("."), option_id


def test_a_pipeline_as_the_site_does_it_is_taken_along_whole():
    assert all(mapping.finds_the_same(Pipeline(), target) for target in BOTH)


# ---- The code ---- #


def written(pipeline: Pipeline, target: Any, name: str = "Mine", **how: Any) -> str:
    return code.written(name, pipeline, target, **how)


@pytest.mark.parametrize("target", BOTH)
@pytest.mark.parametrize("which, pipeline", EACH, ids=[name for name, _ in EACH])
def test_the_file_compiles_imports_what_is_pinned_and_holds_every_setting(which, pipeline, target):
    files = {doc_id: f"file {n}.md" for n, doc_id in enumerate(pipeline.searching.only.documents)}
    text = written(pipeline, target, files=files)
    tree = ast.parse(text)
    compile(text, "exported.py", "exec")

    imported = {name for node in ast.walk(tree) for name in _imported(node)}
    packages = {code._PACKAGE.get(name, name) for name in imported - set(sys.stdlib_module_names) - {"__future__"}}
    assert packages <= set(code.PINS)
    installs = " ".join(line[2:] for line in text.split("\n\n")[0].split("\n") if "==" in line)
    assert all(f"{package}=={code.PINS[package]}" in installs for package in packages)

    # The parts are of a dozen files of the site: a name that two of them have would mean the one that comes last.
    names = [name for node in tree.body for name in code._name_of(node).split(", ") if name]
    assert sorted(names) == sorted(set(names))

    constants = _constants(tree)
    used = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load)}
    assert set(constants) <= used  # none is only for show
    head = text[: text.index("from __future__")]
    paths = {found["path"]: constants[found["name"]] for found in code._SETTING.finditer(text)}
    for option in registry.chosen(pipeline):
        assert f"({option.id})" in head
        for path in option.reads:
            value = pipeline.setting(path)
            if path in TYPED:
                assert paths[path] == value
            else:
                assert f"{path} = {code._literal(value)}" in head or path == "vectors.model"
                assert paths.get(path, value) == value or path == "vectors.model"
    if "searching.only.documents" in paths:
        assert paths["searching.only.documents"] == list(files.values())

    for option_id, how in mapping.of(pipeline, target).items():
        assert not how.says or how.says in " ".join(re.sub(r"\n# +", " ", head).split()), option_id
    if mapping.finds_the_same(pipeline, target):
        assert "#   near" not in head


def _imported(node: ast.AST) -> List[str]:
    if isinstance(node, ast.Import):
        return [one.name.partition(".")[0] for one in node.names]
    return [(node.module or "").partition(".")[0]] if isinstance(node, ast.ImportFrom) else []


def _constants(tree: ast.Module) -> Dict[str, Any]:
    found = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name) and re.fullmatch(r"[A-Z][A-Z0-9_]*", node.targets[0].id):
            try:
                found[node.targets[0].id] = ast.literal_eval(node.value)
            except ValueError:  # worked out, and not a setting
                pass
    return found


def test_ruff_finds_nothing_in_any_of_them(tmp_path):
    """No name that is not there, none that nobody uses, no import too many."""
    for target in BOTH:
        for n, (_, pipeline) in enumerate(EACH):
            (tmp_path / f"{target}_{n}.py").write_text(written(pipeline, target), encoding="utf-8")
        for provider in code._OF_THE_PROVIDER:
            (tmp_path / f"{target}_{provider}.py").write_text(written(Pipeline(), target, site=code.Site(provider=provider)), encoding="utf-8")
    ran = subprocess.run(
        [sys.executable, "-m", "ruff", "check", "--isolated", "--select", "E9,F,I", "--line-length", "127", "--output-format", "concise",
         str(tmp_path)],
        capture_output=True, text=True,
    )
    assert ran.returncode == 0, ran.stdout[-3000:]


@pytest.mark.parametrize("provider", ["anthropic", "gemini", "groq", "ollama", "openai", "openrouter"])
@pytest.mark.parametrize("target", BOTH)
def test_the_key_comes_from_the_usual_place_and_is_named(target, provider):
    text = written(Pipeline(), target, site=code.Site(provider=provider, chat_model="some-model"))
    ast.parse(text)
    key = code._KEYS.get(provider)
    if key and not (target == "llamaindex" and provider in ("anthropic", "gemini")):
        assert f"export {key}=" in text and f"read from the environment: {key}" in text
    assert "some-model" in text


@pytest.mark.parametrize("provider", ["anthropic", "gemini", "groq", "ollama", "openai", "openrouter"])
@pytest.mark.parametrize("target", BOTH)
def test_it_asks_the_chat_model_with_the_settings_that_the_site_sends(target, provider, monkeypatch):
    """A temperature that a model refuses would fail every question, and with 512 tokens one that thinks first may write nothing."""
    from src.providers.registry import get_provider_class

    asks_as = get_provider_class(provider)
    pipeline = Pipeline.model_validate({"answer": {"temperature": 0.2, "max_tokens": 256}})
    text = written(pipeline, target, site=code.Site(provider=provider, chat_model="some-model"))
    names = _constants(ast.parse(text))
    # What does nothing there is not in the file as if it did.
    assert names.get("TEMPERATURE") == (0.2 if asks_as.SENDS_TEMPERATURE else None)
    assert (names.get("MAX_TOKENS"), names.get("LEAST_ROOM")) == ((None, asks_as.MIN_OUTPUT_TOKENS) if asks_as.MIN_OUTPUT_TOKENS else (256, None))
    assert ("temperature=self.temperature" in text) is (target == "llamaindex" and asks_as.SENDS_TEMPERATURE)
    if target == "llamaindex":
        assert ("most = max(most, LEAST_ROOM)" in text) is bool(asks_as.MIN_OUTPUT_TOKENS)
        return
    monkeypatch.setenv("OPENROUTER_API_KEY", "a stand-in")
    chat_model = _module(text).chat_model
    chat_model.__globals__["init_chat_model"] = lambda model, **how: how
    for most, temperature in ((120, 0.0), (256, 0.2), (20_000, 0.5)):
        how = chat_model(most, temperature)
        assert (how.get("max_tokens") or how.get("num_predict")) == max(most, asks_as.MIN_OUTPUT_TOKENS)
        assert ("temperature" in how) is asks_as.SENDS_TEMPERATURE and how.get("temperature", temperature) == temperature


def test_the_pins_are_those_that_the_workflow_installs():
    lines = (PROJECT_ROOT / "requirements-export.txt").read_text(encoding="utf-8").splitlines()
    assert {tuple(line.split("==")) for line in lines if line and not line.startswith("#")} == set(code.PINS.items())
    workflow = (PROJECT_ROOT / ".github" / "workflows" / "export.yml").read_text(encoding="utf-8")
    assert "requirements-export.txt" in workflow and f'"{code.PYTHON}"' in workflow


def test_it_begins_with_the_two_lines_on_the_license_and_says_nothing_else_of_one():
    """Its functions are the site's, and stay under the site's license. The pipeline itself is the person's own: its file says nothing."""
    lines = [
        "# Parts of this file are from The RAG Observatory: https://github.com/Surendra-4/rag-observatory",
        "# They stay under its license (SPDX: LicenseRef-MITNC-1.1): see the file LICENSE there.",
    ]
    said = r"\bMIT\b|(?i:open.source|licen[cs]e|copyright|SPDX)"  # "mit" is a word of German, which it tells from English
    for target in BOTH:
        for _, pipeline in EACH:
            text = written(pipeline, target)
            assert text.split("\n")[:2] == lines and "Made with the RAG Observatory, https://ragobservatory.com" in text
            assert not re.search(said, text.split("\n", 2)[2])
    assert not re.search(said, as_a_file("Mine", Pipeline()))
    footer = (PROJECT_ROOT / "frontend/src/components/layout/SiteFooter.tsx").read_text(encoding="utf-8")
    assert f'REPO = "{code.SOURCE}"' in footer  # one address, here and on every page


def test_the_usual_name_of_an_option_is_the_one_that_the_page_has():
    words = PROJECT_ROOT / "frontend" / "src" / "lib" / "pipelines" / "words.ts"
    if not words.exists():
        pytest.skip("the words of the page are not here yet")
    for option_id in ("vectors.name_in_front", "vectors.heading_in_front"):
        said = words.read_text(encoding="utf-8").split(f'"{option_id}": {{')[1].split("}")[0]
        assert f'term: "{mapping.HEADERS}"' in said and mapping.HEADERS in mapping.ROWS[option_id].name


# ---- What a person typed, and what is this server's ---- #


@pytest.mark.parametrize("target", BOTH)
@pytest.mark.parametrize("typed", TEXTS, ids=range(len(TEXTS)))
def test_no_text_of_a_person_becomes_code(typed, target):
    """The file is the same but for the texts in it, whatever they are."""
    def shape(text: str) -> str:
        tree = ast.parse(text)
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                node.value = ""
        return ast.dump(tree)

    def of(text: str) -> Pipeline:
        return Pipeline.model_validate({
            "vectors": {"model": text}, "question": {"abbreviations": {text: text}}, "answer": {"add": text},
            "searching": {"only": {"documents": ["d"], "labels": [text], "kinds": [text]}},
        })

    text = written(of(typed), target, name=typed, files={"d": typed}, site=code.Site(chat_model=typed, reader=typed))
    plain = written(of("plain"), target, name="plain", files={"d": "plain"}, site=code.Site(chat_model="plain", reader="plain"))
    assert shape(text) == shape(plain)
    assert len(text.splitlines()) == len(plain.splitlines())
    assert not re.search("[\u202a-\u202e\u2066-\u2069\u2028\u2029\x00\x0c]", text)


def test_nothing_of_this_server_is_in_it(monkeypatch):
    settings = Settings(_env_file=None)  # type: ignore[call-arg]
    settings.llm.base_url = "http://the-servers-own-address:1234"

    class Model:
        name, model, base_url = "groq", "openai/gpt-oss-120b", "http://the-servers-own-address:1234"
        api_key = "-".join(["nobody", "may", "see"])

    class Library:
        llm = Model()

    Library.settings = settings  # type: ignore[attr-defined]
    site = code.site_of(Library())
    assert (site.provider, site.chat_model, site.stems) == ("groq", "openai/gpt-oss-120b", "english")
    for target in BOTH:
        text = written(Pipeline(), target, site=site)
        assert "own-address" not in text and "nobody-may-see" not in text and str(PROJECT_ROOT) not in text


def test_a_file_that_is_not_known_here_is_left_out():
    pipeline = Pipeline.model_validate({"searching": {"only": {"documents": ["doc_1", "doc_2"]}}})
    text = written(pipeline, "langchain", files={"doc_1": "lease.md"})
    assert 'ONLY_FILES = ["lease.md"]' in text and "doc_1" not in text and "doc_2" not in text


# ---- The functions that go along do what the site's do ---- #

WORDS = [
    "a", "word", " ", "  ", "\n", "\n\n", ". ", "? ", "\t", "x" * 40, "longer words here ", "\n\n\n", "字。", "é", "e\u0301", "\u200d", "1. ",
    "# One\n", "## Two\n", "Under\n===\n", "- a point\n", "| a | b |\n", "name | age\n", "ann | 34\n", "ann@example.com ", "+49 30 1234567 ",
    "4111 1111 1111 1111 ", "exam-\nple ", "well-\nknown ", "well-known ", "\ufb01sh ", "in 2024 ", "2024 euros ", "```\n", "Page 1 of 3\n", "\u00ad",
]


def texts(seed: int, how_many: int, most: int = 400) -> List[str]:
    rng = random.Random(seed)
    return ["".join(rng.choices(WORDS, k=rng.randint(1, most))) for _ in range(how_many)]


ON_DISK = [(PROJECT_ROOT / name).read_text(encoding="utf-8") for name in ("README.md", "DESIGN.md", "docs/ARCHITECTURE.md")]
SOME = [*texts(1, 150), *ON_DISK]


def test_whole_sentences_are_the_sites_own():
    from src.pipelines.export.parts import common

    for text in SOME:
        for size, overlap in ((500, 50), (200, 0), (300, 150)):
            assert common.cut_whole_sentences(text, size, overlap) == TextChunker(size, overlap).cut(text)


PARTS_OF_OTHERS = (registry.CUT_UP, registry.SEGMENTS_OF, registry.IN_FRONT)
there = pytest.mark.skipif(any(part.if_there() is None for part in PARTS_OF_OTHERS), reason="the other packages are not there yet")


@there
@pytest.mark.parametrize("by", ["length", "breaks", "headings", "meaning", "sentences"])
def test_a_long_file_becomes_the_same_passages(by, tmp_path):
    """Every way of cutting, over texts that are divided first because they are long, with headings, large pieces and what the model
    reads in front."""
    from src.pipelines.spec import Cleaning, Cutting, Vectors
    from tests.pipelines.export_runner import vector_of

    if by == "breaks":
        pytest.importorskip("langchain_text_splitters")
    import numpy as np

    Page, marks_in_markdown, segments = (
        registry.load(f"src.pipelines.segments:{name}") for name in ("Page", "marks_in_markdown", "segments")
    )

    def vectors(texts: Any, of: str = "passage") -> Any:
        return np.array([vector_of(text) for text in texts])

    for n, text in enumerate([*texts(2, 25), *ON_DISK]):
        for size, overlap in ((500, 50), (200, 100), (900, 0)):
            pipeline = Pipeline.model_validate({
                "cutting": {"by": by, "size": size, "overlap": overlap, "deepest_heading": 2, "jump": 90, "large": {"size": 1500}},
                "vectors": {"in_front": ["name", "heading"]}, "sent": {"neighbours": 1},
            })
            ours = _exported(pipeline, tmp_path)
            cutting, found, larges = Cutting.model_validate(pipeline.cutting.model_dump()), [], []  # type: ignore[var-annotated]
            for segment in segments("d", [Page(None, text, marks_in_markdown(text))], "markdown", Cleaning()):
                cuts = registry.CUT_UP()(segment, cutting, vectors)  # type: ignore[arg-type]
                read = [registry.IN_FRONT()(piece, "a file.md", Vectors(in_front=["name", "heading"])) for piece in cuts.pieces]
                found += [(piece.text, piece.headings, front, len(larges) + (piece.large or 0)) for piece, front in zip(cuts.pieces, read)]
                larges += [piece.text for piece in cuts.larges]
            pipeline_here = object.__new__(ours.Pipeline)
            pipeline_here.larges = []
            pipeline_here.vectors_of = vectors
            passages = pipeline_here.passages_of([ours.File("a file.md", "markdown", 0.0, [(None, text.replace("\x00", ""))])])
            assert [(one.text, one.headings, ours.as_read(one), one.large) for one in passages] == found, (n, size)
            assert pipeline_here.larges == larges, (n, size)


def _exported(pipeline: Pipeline, tmp_path: Any) -> Any:
    """The file as a module, without the libraries that are not here."""
    text = written(pipeline, "langchain")
    path = tmp_path / "exported.py"
    path.write_text(text, encoding="utf-8")
    return _module(text)


def _module(text: str) -> Any:
    """Its functions and the class, without what needs LangChain."""
    from types import SimpleNamespace

    tree = ast.parse(text)
    here: Set[str] = set(sys.stdlib_module_names) | {"numpy", "bm25s", "Stemmer", "pypdf", "__future__"}
    here |= {"langchain_text_splitters"} if find_spec("langchain_text_splitters") else set()
    tree.body = [
        node for node in tree.body
        if not (_imported(node) and not set(_imported(node)) <= here) and getattr(node, "name", "") not in ("Passages", "Engine", "Vectors", "ChatModel")
        and not isinstance(node, ast.If)
    ]
    names: Dict[str, Any] = {"__name__": "exported"}
    exec(compile(tree, "exported.py", "exec"), names)
    return SimpleNamespace(**names)


@there
def test_tidying_gives_what_the_site_gives():
    from src.pipelines.spec import Cleaning

    Page, segments = (registry.load(f"src.pipelines.segments:{name}") for name in ("Page", "segments"))

    pages_of: List[List[str]] = [[text] for text in SOME]
    rng = random.Random(4)
    for _ in range(60):
        body = texts(rng.randint(0, 10 ** 6), rng.randint(3, 8), 40)
        pages_of.append([f"The lease of Ann\n{text}\nPage {n} of {len(body)}\n" if rng.random() < 0.9 else text for n, text in enumerate(body, 1)])
    for cleaning in (
        {"tidy": True}, {"repeated_lines": 50}, {"column_names": True}, {"hide": ["email", "phone", "card"]}, {"hide": ["phone"]},
        {"tidy": True, "repeated_lines": 60, "column_names": True, "hide": ["email", "card"]},
    ):
        ours = _module(written(Pipeline.model_validate({"cleaning": cleaning}), "langchain"))
        for pages in pages_of:
            theirs = {segment.page: [] for segment in segments("d", [Page(n, page) for n, page in enumerate(pages)], "pdf", Cleaning(**cleaning))}  # type: ignore[var-annotated]
            for segment in segments("d", [Page(n, page) for n, page in enumerate(pages)], "pdf", Cleaning(**cleaning)):
                theirs[segment.page].append(segment.text)
            for n, page in enumerate(ours.cleaned(pages)):
                assert page == "".join(theirs[n]) if n in theirs else not page.strip(), cleaning


@there
def test_years_and_copies_are_those_the_site_finds():
    from src.pipelines import copies, facts

    ours = _module(written(Pipeline.model_validate({"searching": {"only": {"names_year": 2024}}, "copies": {"exact": True, "near": 85}}), "langchain"))
    for text in SOME:
        assert ours.years_in(text) == set(facts.in_the_text(text).get("years", ()))
    rng = random.Random(5)
    few = "the rent is due on the first day of each month and it is 900 euros or 950 euros 字 字 字 .".split()
    for _ in range(60):
        said = [" ".join(rng.choices(few, k=rng.randint(1, 14))) for _ in range(rng.randint(2, 40))]
        said += [" ".join([*one.split(), "too"]) for one in rng.sample(said, 2)] + [f" {said[0]}  "]
        passages = [ours.Passage(n, text, "a.md", "text", 0.0, None) for n, text in enumerate(said)]
        same = {pair.other for pair in copies.same(said)}
        assert [one.number for one in ours.without_exact_copies(passages)] == [n for n in range(len(said)) if n not in same]
        near = {pair.other for pair in copies.alike(said, 0.85)}
        assert [one.number for one in ours.without_near_copies(passages, 85)] == [n for n in range(len(said)) if n not in near]


@there
def test_equals_come_in_the_order_the_site_has_them_in():
    """Eighty passages with a handful of scores among them: found by words, and taken for variety."""
    import numpy as np

    from src.pipelines.choosing import choose
    from src.pipelines.contracts import Hit
    from src.pipelines.searching import look
    from src.pipelines.spec import Cutting, Searching, Sent
    from tests.test_pipelines_search import _plain_set

    ours = _module(written(Pipeline.model_validate({"sent": {"variety": 0.5}}), "langchain"))
    said = ["the rent is due", "the rent is due again in May", "a quiet garden", "rent and garden"] * 20
    passages = [ours.Passage(n, text, "a.md", "text", 0.0, None) for n, text in enumerate(said)]
    words = ours.WordSearch(passages, 1.5, 0.75)
    for most in (5, 11, 17, 50):
        theirs = look.words(_plain_set(said), "rent garden", np.zeros(2), np.ones(80, dtype=bool), Searching(shortlist=most))
        assert [(one.number, score) for one, score in words.search("rent garden", most)] == [(hit.row, hit.score) for hit in theirs], most
    for seed in range(20):
        four = np.random.default_rng(seed).normal(size=(4, 384))
        vectors = (four / np.linalg.norm(four, axis=1, keepdims=True)).astype(np.float32)[np.arange(40) % 4]
        hits = [Hit(row, 1.0, {}) for row in range(40)]
        site = choose(hits, _plain_set(said[:40], vectors), np.ones(40, dtype=bool), Sent(count=20, variety=0.5, variety_among=40), Cutting())
        assert [one.number for one, _ in ours.varied([(one, 1.0) for one in passages[:40]], vectors, 0.5)[:20]] == [one.row for one in site]


def test_a_folder_is_read_as_the_site_reads_its_files(tmp_path):
    from src.loaders.registry import default_registry
    from src.pipelines.export.parts import common

    (tmp_path / "b.md").write_bytes("# Ünï\r\nA line\r\n".encode() + b"\xff")
    (tmp_path / "a.txt").write_text("Plain.", encoding="utf-8")
    (tmp_path / "c.xyz").write_text("not read", encoding="utf-8")
    files = common.read_folder(str(tmp_path))
    assert [(file.name, file.kind) for file in files] == [("a.txt", "text"), ("b.md", "markdown")]
    for file in files:
        assert [text for _, text in file.pages] == [page.text for page in default_registry().find(tmp_path / file.name).load(tmp_path / file.name).pages]


def test_the_parts_are_read_and_never_run_by_the_server():
    """Nothing of them is imported when the code is made: LangChain is not here."""
    ran = subprocess.run([sys.executable, "-c", (
        "import sys; from src.pipelines.export import code; from src.pipelines.spec import Pipeline\n"
        "code.written('x', Pipeline(), 'langchain'); code.written('x', Pipeline(), 'llamaindex')\n"
        "print([name for name in sys.modules if name.startswith(('src.pipelines.export.parts', 'langchain', 'llama_index', 'openai'))])"
    )], capture_output=True, text=True, cwd=PROJECT_ROOT)
    assert ran.stdout.strip() == "[]", ran.stderr[-2000:]
    assert PARTS
