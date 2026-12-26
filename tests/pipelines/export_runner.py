"""Runs exported files with the real LangChain or LlamaIndex, in the environment that has it, and tells what they did.

    python export_runner.py JOB.json

The job is a dictionary: ``target``, ``folder`` with the files to read, ``cases`` (each the path of an exported file, and the
questions to ask it, each with its history), and ``paths`` to add behind those that Python has. It writes a list to standard output:
for each case and question what the chat model was sent and what the file gave.

The models are stand-ins: :func:`vector_of`, :func:`reply_to` and :class:`Reader`. They need nothing but NumPy, so
``tests/test_pipelines_export_run.py`` gives the site the same.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any, Dict, List

NUMBERS = 384
MADE_UP = "-".join(["made", "up", "for", "this", "test"])  # what stands in the place of a person's key


def direction_of(word: str) -> Any:
    import numpy as np

    digests = b"".join(hashlib.sha256(f"{n} {word}".encode("utf-8", "surrogatepass")).digest() for n in range(NUMBERS // 32))
    return np.frombuffer(digests, dtype=np.uint8).astype(np.float64) - 127.5


def vector_of(text: str) -> Any:
    """Each word points somewhere, and a text where its words point together. Texts that share words are alike."""
    import numpy as np

    vector = sum((direction_of(word) for word in re.findall(r"\w+", text.lower()) or [text]), np.zeros(NUMBERS))
    return (vector / np.linalg.norm(vector)).astype(np.float32)


def reply_to(messages: List[List[str]]) -> str:
    """What the chat model writes, by what it is asked for: the same for the same request."""
    rules, asked = messages[0][1] if len(messages) > 1 else "", messages[-1][1]
    if asked.startswith("Rewrite the last question"):
        return "Sure! Rewritten question: \"Who pays for a broken lamp in the stairs?\""
    if '"order", is the list' in rules:
        numbers = re.findall(r"^\[(\d+)\] ", asked, re.MULTILINE)
        return json.dumps({"order": [int(number) for number in reversed(numbers)]})
    if "exactly the fields below" in rules:
        count = {name: int(n) for name, n in re.findall(r'- "(\w+)": (?:exactly|if several things are asked, 2 to) (\d+)', rules)}
        texts = ["What does the lease say about the rent?", "Who has to be told of the damage?", "When does the engineer come?",
                 "Which animals are allowed in the flat?", "What is broken in the garden?"]
        form: Dict[str, Any] = {name: texts[: min(n, len(texts))] for name, n in count.items() if name in ("wordings", "parts")}
        if "imagined" in count:
            form["imagined"] = [f"The landlord pays for the repair number {n}, and the tenant is told of it." for n in range(count["imagined"])]
        if '- "wider"' in rules:
            form["wider"] = "What are the duties of the tenant and of the landlord?"
        if '- "search"' in rules:
            form["search"] = "zzz" not in asked
        # In a frame, as a model often writes it. And once with a word before it, which neither side takes for a reply.
        return ("Here it is:\n" if "laundry" in asked or "dog" in asked else "") + f"```json\n{json.dumps(form)}\n```"
    if '"searches"' in rules:
        return next_searches(rules, asked)
    return "It says so [1]."


#: What a model could want to know next: some of it leads on by a name, and some is not in the files.
_NEXT = [
    "Who oils the hinges of the gate?", "Maria Keller", "What does the engineer say about the pump?", "the price of tea in the harbour",
    "When are the bins emptied?", "Which rent is due for the garage?", "How long are the quiet hours?", "Who may keep a snake?",
]


def next_searches(rules: str, asked: str) -> str:
    """As many as may be asked for, by a number made of the request: so another request gets others, and the same request the same. It
    is enough for some, and for some it is no list."""
    number = int(hashlib.sha256(re.sub(r"=== \w{12} ", "", asked).encode()).hexdigest()[:8], 16)
    most = int(re.search(r'"maxItems": (\d+)', rules)[1])  # type: ignore[index]
    if number % 7 == 0:
        return json.dumps({"searches": []})
    if number % 11 == 0:
        return "I would look for the boiler next."
    return json.dumps({"searches": [_NEXT[(number + n) % len(_NEXT)] for n in range(1 + number % most)]})


class Asked:
    """What a stand-in for a chat model was sent, and what it says."""

    def __init__(self) -> None:
        self.calls: List[List[List[str]]] = []

    def answer(self, messages: List[List[str]]) -> str:
        self.calls.append(messages)
        return reply_to(messages)


def with_langchain(asked: Asked) -> Dict[str, Any]:
    from langchain_core.embeddings import Embeddings
    from langchain_core.language_models.chat_models import SimpleChatModel

    class StandIn(Embeddings):
        def embed_documents(self, texts):
            return [vector_of(text).tolist() for text in texts]

        def embed_query(self, text):
            return vector_of(text).tolist()

    class Model(SimpleChatModel):
        @property
        def _llm_type(self):
            return "a stand-in"

        def _call(self, messages, stop=None, run_manager=None, **kwargs):
            return asked.answer([[{"human": "user"}.get(one.type, one.type), one.content] for one in messages])

    return {"embeddings": StandIn(), "model": Model()}


def with_llamaindex(asked: Asked) -> Dict[str, Any]:
    from llama_index.core.embeddings import BaseEmbedding
    from llama_index.core.llms import ChatMessage, ChatResponse, CompletionResponse, CustomLLM, LLMMetadata

    class StandIn(BaseEmbedding):
        def _get_query_embedding(self, query):
            return vector_of(query).tolist()

        async def _aget_query_embedding(self, query):
            return self._get_query_embedding(query)

        def _get_text_embedding(self, text):
            return vector_of(text).tolist()

    class Model(CustomLLM):
        @property
        def metadata(self):
            return LLMMetadata()

        def chat(self, messages, **kwargs):
            text = asked.answer([[one.role.value, one.content] for one in messages])
            return ChatResponse(message=ChatMessage(role="assistant", content=text))

        def complete(self, prompt, formatted=False, **kwargs):
            return CompletionResponse(text="")

        def stream_complete(self, prompt, formatted=False, **kwargs):
            yield CompletionResponse(text="")

    return {"embeddings": StandIn(), "model": Model()}


class Reader:
    """A stand-in for the second reader: how many words of the question a passage has."""

    def predict(self, pairs, **_: Any) -> List[float]:
        return [float(len(set(re.findall(r"\w+", a.lower())) & set(re.findall(r"\w+", b.lower())))) for a, b in pairs]


def loaded(path: str) -> Any:
    spec = importlib.util.spec_from_file_location("exported", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["exported"] = module
    spec.loader.exec_module(module)
    return module


def ask_over_http(module: Any, target: str) -> Dict[str, Any]:
    """The file's own chat model, as the client of the provider sends it, to an address on this computer."""
    seen: Dict[str, Any] = {}

    class Provider(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            seen.update(path=self.path, key=self.headers.get("Authorization"), body=body)
            reply = json.dumps({
                "id": "1", "object": "chat.completion", "created": 0, "model": body["model"],
                "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "It says so [1]."}}],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(reply)))
            self.end_headers()
            self.wfile.write(reply)

        def log_message(self, *_: Any) -> None:
            pass

    server = HTTPServer(("127.0.0.1", 0), Provider)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    address = f"http://127.0.0.1:{server.server_port}"
    os.environ["GROQ_API_KEY"] = MADE_UP
    if target == "langchain":
        os.environ["GROQ_API_BASE"] = address
    else:
        client = module.OpenAI
        module.OpenAI = lambda **how: client(**{**how, "base_url": address})
    pipeline = object.__new__(module.Pipeline)
    pipeline.model = None
    said = pipeline.chat("the rules", "the question", 77, 0.25)
    server.shutdown()
    return {**seen, "said": said}


def run(job: Dict[str, Any]) -> List[Any]:
    sys.path += job.get("paths", [])
    told = []
    for case in job["cases"]:
        module = loaded(case["file"])
        if case.get("over_http"):
            told.append(ask_over_http(module, job["target"]))
            continue
        asked = Asked()
        models = (with_langchain if job["target"] == "langchain" else with_llamaindex)(asked)
        if hasattr(module, "LABELS"):
            module.LABELS.update(case.get("labels", {}))
        if case.get("its_own_model"):  # the one that the file names makes the vectors
            del models["embeddings"]
        pipeline = module.Pipeline(job["folder"], **models, reader=Reader())
        answers = []
        for question, history in case["questions"]:
            asked.calls.clear()
            answer = pipeline.ask(question, [tuple(turn) for turn in history])
            found = {"calls": list(asked.calls), "text": answer.text, "sent": [one.text for one in answer.sent]}
            if not history:
                asked.calls.clear()
                retrieved = pipeline.as_retriever()
                if job["target"] == "langchain":
                    found["retrieved"] = [document.page_content for document in retrieved.invoke(question)]
                else:
                    found["retrieved"] = [one.node.text for one in retrieved.retrieve(question)]
                    found["queried"] = str(pipeline.as_query_engine().query(question))
            answers.append(found)
        told.append({"passages": [passage.text for passage in pipeline.passages], "answers": answers})
    return told


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as job_file:
        result = run(json.load(job_file))
    print("\n" + json.dumps(result))
