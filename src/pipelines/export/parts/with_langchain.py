"""What LangChain does in an exported pipeline. The methods here join those of ``common.Pipeline``."""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional

import numpy as np
from langchain.chat_models import init_chat_model
from langchain_classic.retrievers import EnsembleRetriever
from langchain_core.documents import Document
from langchain_core.retrievers import BaseRetriever
from langchain_core.runnables import RunnableLambda
from langchain_core.vectorstores import InMemoryVectorStore
from langchain_huggingface import HuggingFaceEmbeddings
from langchain_text_splitters import RecursiveCharacterTextSplitter
from sentence_transformers import CrossEncoder

from src.pipelines.export.parts import common
from src.pipelines.export.parts.common import (
    CHAT_MODEL,
    CONSTANT,
    K1,
    LEAST_ROOM,
    MEANING_WEIGHT,
    OVERLAP,
    PASSAGE_PREFIX,
    PROVIDER,
    QUESTION_PREFIX,
    READER,
    SIZE,
    VECTOR_MODEL,
    B,
    Passage,
    Ranking,
    Sent,
    WordSearch,
    as_read,
    narrowed,
    read_folder,
)

#: if provider.groq
# The key of the chat model is read from the environment: GROQ_API_KEY.
#: end
#: if provider.openai
# The key of the chat model is read from the environment: OPENAI_API_KEY.
#: end
#: if provider.anthropic
# The key of the chat model is read from the environment: ANTHROPIC_API_KEY.
#: end
#: if provider.gemini
# The key of the chat model is read from the environment: GOOGLE_API_KEY.
#: end
#: if provider.openrouter
# The key of the chat model is read from the environment: OPENROUTER_API_KEY.
#: end
#: if provider.ollama
# The chat model runs on your own computer, in Ollama, and needs no key.
#: end


def chat_model(most: int, temperature: float = 0.0) -> Any:
    #: if not takes.length
    most = max(most, LEAST_ROOM)
    #: end
    how: Dict[str, Any] = {}
    #: if takes.temperature
    how["temperature"] = temperature
    #: end
    #: if not takes.temperature
    # This chat model is sent no temperature, as on the site: it would refuse one.
    #: end
    #: if provider.openrouter
    return init_chat_model(
        CHAT_MODEL, model_provider="openai", base_url="https://openrouter.ai/api/v1", api_key=os.environ["OPENROUTER_API_KEY"],
        max_tokens=most, **how,
    )
    #: end
    #: if provider.ollama
    return init_chat_model(CHAT_MODEL, model_provider=PROVIDER, num_predict=most, **how)
    #: end
    #: if provider.gemini
    return init_chat_model(CHAT_MODEL, model_provider="google_genai", max_tokens=most, **how)
    #: end
    #: if provider.groq or provider.openai or provider.anthropic
    return init_chat_model(CHAT_MODEL, model_provider=PROVIDER, max_tokens=most, **how)
    #: end


class Pipeline(common.Pipeline):
    def __init__(self, folder: str, embeddings: Any = None, model: Any = None, reader: Any = None) -> None:
        """``embeddings`` and ``model`` can be any others that LangChain has."""
        self.model = model
        #: if vectors
        #: if not prefixes
        self.embeddings = embeddings or HuggingFaceEmbeddings(model_name=VECTOR_MODEL, encode_kwargs={"normalize_embeddings": True})
        #: end
        #: if prefixes
        self.embeddings = embeddings or HuggingFaceEmbeddings(
            model_name=VECTOR_MODEL, encode_kwargs={"normalize_embeddings": True, "prompt": PASSAGE_PREFIX},
            query_encode_kwargs={"normalize_embeddings": True, "prompt": QUESTION_PREFIX},
        )
        #: end
        #: end
        #: if second_reading.model
        self.reader = reader or CrossEncoder(READER)
        #: end
        #: if cutting.large
        self.larges: List[str] = []
        #: end
        self.passages = self.passages_of(read_folder(folder))
        #: if narrowed
        self.searched = narrowed(self.passages)
        #: end
        #: if not narrowed
        self.searched = self.passages
        #: end
        #: if words
        self.words = WordSearch(self.searched, K1, B)
        #: end
        #: if vectors
        # Any other vector store of LangChain can stand here.
        self.store = InMemoryVectorStore(self.embeddings)
        #: if as_read
        texts = [as_read(passage) for passage in self.passages]
        #: end
        #: if not as_read
        texts = [passage.text for passage in self.passages]
        #: end
        self.store.add_documents(
            [Document(page_content=text, metadata={"number": number}) for number, text in enumerate(texts)],
            ids=[str(number) for number in range(len(texts))],
        )
        #: end
        #: if all_vectors
        self.vectors = np.array([self.store.store[str(passage.number)]["vector"] for passage in self.passages], dtype=np.float32)
        #: end

    # ---- What LangChain does ---- #

    def as_retriever(self) -> Passages:
        """The search alone, for a chain or an agent of your own."""
        return Passages(pipeline=self)

    def cut_at_breaks(self, text: str) -> List[str]:
        """Between paragraphs where that is enough, else between lines, else between words."""
        return RecursiveCharacterTextSplitter(chunk_size=SIZE, chunk_overlap=OVERLAP).split_text(text)

    def vectors_of(self, texts: List[str]) -> Any:
        return self.embeddings.embed_documents(texts)

    def vector_of(self, question: str) -> Any:
        return np.array(self.embeddings.embed_query(question), dtype=np.float32)

    def likeness(self, question: str) -> Dict[int, float]:
        """How like the question each passage is, by its number: the cosine of their vectors."""
        # All of them are asked for, and of equals the one that comes first stays first. For a large store ask for fewer.
        found = self.store.similarity_search_with_score(question, k=max(1, len(self.passages)))
        # Rounded, so that of two passages with the same vector neither is nearer.
        return {document.metadata["number"]: float(np.float32(score)) for document, score in found}

    def by_meaning(self, question: str, among: List[Passage], most: int) -> Ranking:
        alike = self.likeness(question)
        return sorted(((passage, alike[passage.number]) for passage in among), key=lambda one: -one[1])[:most]

    def both_merged(self, question: str, among: List[Passage], most: int) -> Ranking:
        """One ranking out of both, by the places alone (RRF)."""
        def documents(ranking: Ranking) -> List[Document]:
            return [Document(page_content=passage.text, metadata={"number": passage.number}) for passage, _ in ranking]

        both = EnsembleRetriever(
            retrievers=[
                RunnableLambda(lambda text: documents(self.by_meaning(text, among, most))),
                RunnableLambda(lambda text: documents(self.by_words(text, among, most))),
            ],
            weights=[MEANING_WEIGHT, 1 - MEANING_WEIGHT], c=CONSTANT, id_key="number",
        )
        found = both.invoke(question)
        return [(self.passages[document.metadata["number"]], 1 / place) for place, document in enumerate(found, 1)]

    def chat(self, rules: Optional[str], asked: str, most: int, temperature: float = 0.0) -> str:
        said = [("system", rules)] if rules else []
        return str((self.model or chat_model(most, temperature)).invoke([*said, ("human", asked)]).text)


class Passages(BaseRetriever):
    """The search of a pipeline as LangChain takes one."""

    pipeline: Any

    def _get_relevant_documents(self, query: str, *, run_manager: Any) -> List[Document]:
        def about(one: Sent) -> Dict[str, Any]:
            return {"file": one.passage.file, "page": one.passage.page, "score": one.score}

        return [Document(page_content=one.text, metadata=about(one)) for one in self.pipeline.search(query)]
