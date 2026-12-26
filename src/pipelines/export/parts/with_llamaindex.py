"""What LlamaIndex does in an exported pipeline. The methods here join those of ``common.Pipeline``."""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional, Sequence

import numpy as np
from langchain_text_splitters import RecursiveCharacterTextSplitter
from llama_index.core import VectorStoreIndex
from llama_index.core.base.response.schema import Response
from llama_index.core.embeddings import BaseEmbedding
from llama_index.core.llms import ChatMessage, ChatResponse, CompletionResponse, CustomLLM, LLMMetadata, MessageRole
from llama_index.core.node_parser import LangchainNodeParser
from llama_index.core.query_engine import CustomQueryEngine
from llama_index.core.retrievers import BaseRetriever
from llama_index.core.schema import NodeWithScore, QueryBundle, TextNode
from openai import OpenAI
from sentence_transformers import CrossEncoder, SentenceTransformer

from src.pipelines.export.parts import common
from src.pipelines.export.parts.common import (
    CHAT_MODEL,
    K1,
    LEAST_ROOM,
    OVERLAP,
    PASSAGE_PREFIX,
    QUESTION_PREFIX,
    READER,
    SIZE,
    VECTOR_MODEL,
    B,
    Passage,
    Ranking,
    WordSearch,
    as_read,
    narrowed,
    read_folder,
)


class Vectors(BaseEmbedding):
    """A model of sentence-transformers. Any other embedding of LlamaIndex can stand in its place."""

    _model: Any = None

    def _embed(self, texts: List[str]) -> List[List[float]]:
        if self._model is None:
            self._model = SentenceTransformer(VECTOR_MODEL)
        return self._model.encode(texts, normalize_embeddings=True, show_progress_bar=False).tolist()

    def _get_query_embedding(self, query: str) -> List[float]:
        #: if prefixes
        query = QUESTION_PREFIX + query
        #: end
        return self._embed([query])[0]

    async def _aget_query_embedding(self, query: str) -> List[float]:
        return self._get_query_embedding(query)

    def _get_text_embedding(self, text: str) -> List[float]:
        return self._get_text_embeddings([text])[0]

    def _get_text_embeddings(self, texts: List[str]) -> List[List[float]]:
        #: if prefixes
        texts = [PASSAGE_PREFIX + text for text in texts]
        #: end
        return self._embed(texts)


#: if provider.groq
# The key of the chat model is read from the environment: GROQ_API_KEY.
#: end
#: if provider.openai
# The key of the chat model is read from the environment: OPENAI_API_KEY.
#: end
#: if provider.openrouter
# The key of the chat model is read from the environment: OPENROUTER_API_KEY.
#: end
#: if provider.ollama
# The chat model runs on your own computer, in Ollama, and needs no key.
#: end
#: if provider.anthropic or provider.gemini
# The site used a chat model that this file has no part for. Give Pipeline(model=...) one of LlamaIndex, for example from the
# package llama-index-llms-anthropic or llama-index-llms-google-genai.
#: end


class ChatModel(CustomLLM):
    """A chat model behind an address that is asked as OpenAI's is. Any other LLM of LlamaIndex can stand in its place."""

    most: int = 512
    #: if takes.temperature
    temperature: float = 0.7
    #: end

    @property
    def metadata(self) -> LLMMetadata:
        return LLMMetadata(model_name=CHAT_MODEL, num_output=self.most, is_chat_model=True)

    def chat(self, messages: Sequence[ChatMessage], **kwargs: Any) -> ChatResponse:
        #: if provider.groq
        client = OpenAI(base_url="https://api.groq.com/openai/v1", api_key=os.environ["GROQ_API_KEY"])
        #: end
        #: if provider.openai
        client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])
        #: end
        #: if provider.openrouter
        client = OpenAI(base_url="https://openrouter.ai/api/v1", api_key=os.environ["OPENROUTER_API_KEY"])
        #: end
        #: if provider.ollama
        client = OpenAI(base_url="http://localhost:11434/v1", api_key="none")
        #: end
        #: if provider.anthropic or provider.gemini
        client = OpenAI()
        #: end
        reply = client.chat.completions.create(
            model=CHAT_MODEL, messages=[{"role": one.role.value, "content": one.content} for one in messages],
            #: if takes.temperature
            temperature=self.temperature,
            #: end
            #: if provider.groq or provider.openai
            max_completion_tokens=self.most,
            #: end
            #: if not provider.groq and not provider.openai
            max_tokens=self.most,
            #: end
        )
        return ChatResponse(message=ChatMessage(role=MessageRole.ASSISTANT, content=reply.choices[0].message.content or ""), raw=reply)

    def complete(self, prompt: str, formatted: bool = False, **kwargs: Any) -> CompletionResponse:
        return CompletionResponse(text=self.chat([ChatMessage(role=MessageRole.USER, content=prompt)]).message.content or "")

    def stream_complete(self, prompt: str, formatted: bool = False, **kwargs: Any) -> Any:
        whole = self.complete(prompt)
        yield CompletionResponse(text=whole.text, delta=whole.text)


class Pipeline(common.Pipeline):
    def __init__(self, folder: str, embeddings: Any = None, model: Any = None, reader: Any = None) -> None:
        """``embeddings`` and ``model`` can be any others that LlamaIndex has."""
        self.model = model
        #: if vectors
        self.embeddings = embeddings or Vectors(model_name=VECTOR_MODEL)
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
        #: if as_read
        texts = [as_read(passage) for passage in self.passages]
        #: end
        #: if not as_read
        texts = [passage.text for passage in self.passages]
        #: end
        vectors = self.vectors_of(texts) if texts else []
        nodes = [TextNode(id_=str(number), text=text, embedding=list(vector)) for number, (text, vector) in enumerate(zip(texts, vectors))]
        # It can be kept in any vector store of LlamaIndex.
        self.index = VectorStoreIndex(nodes, embed_model=self.embeddings)
        #: end
        #: if all_vectors
        self.vectors = np.array(vectors, dtype=np.float32)
        #: end

    # ---- What LlamaIndex does ---- #

    def as_retriever(self) -> Passages:
        """The search alone, for a query engine or an agent of your own."""
        return Passages(self)

    def as_query_engine(self) -> Engine:
        """The search and the answer."""
        return Engine(pipeline=self)

    def cut_at_breaks(self, text: str) -> List[str]:
        """Between paragraphs where that is enough, else between lines, else between words."""
        return LangchainNodeParser(RecursiveCharacterTextSplitter(chunk_size=SIZE, chunk_overlap=OVERLAP)).split_text(text)

    def vectors_of(self, texts: List[str]) -> Any:
        return self.embeddings.get_text_embedding_batch(texts)

    def vector_of(self, question: str) -> Any:
        return np.array(self.embeddings.get_query_embedding(question), dtype=np.float32)

    def likeness(self, question: str) -> Dict[int, float]:
        """How like the question each passage is, by its number: the cosine of their vectors."""
        # All of them are asked for, and of equals the one that comes first stays first. For a large store ask for fewer.
        found = self.index.as_retriever(similarity_top_k=max(1, len(self.passages))).retrieve(question)
        # Rounded, so that of two passages with the same vector neither is nearer.
        return {int(one.node.node_id): float(np.float32(one.score or 0)) for one in found}

    def by_meaning(self, question: str, among: List[Passage], most: int) -> Ranking:
        alike = self.likeness(question)
        return sorted(((passage, alike[passage.number]) for passage in among), key=lambda one: -one[1])[:most]

    def chat(self, rules: Optional[str], asked: str, most: int, temperature: float = 0.0) -> str:
        said = [ChatMessage(role=MessageRole.SYSTEM, content=rules)] if rules else []
        #: if not takes.length
        most = max(most, LEAST_ROOM)
        #: end
        #: if takes.temperature
        model = self.model or ChatModel(most=most, temperature=temperature)
        #: end
        #: if not takes.temperature
        model = self.model or ChatModel(most=most)  # no temperature, as on the site: this chat model would refuse one
        #: end
        return model.chat([*said, ChatMessage(role=MessageRole.USER, content=asked)]).message.content or ""


class Passages(BaseRetriever):
    """The search of a pipeline as LlamaIndex takes one."""

    def __init__(self, pipeline: Pipeline) -> None:
        self._pipeline = pipeline
        super().__init__()

    def _retrieve(self, query_bundle: QueryBundle) -> List[NodeWithScore]:
        return [
            NodeWithScore(node=TextNode(text=one.text, metadata={"file": one.passage.file, "page": one.passage.page}), score=one.score)
            for one in self._pipeline.search(query_bundle.query_str)
        ]


class Engine(CustomQueryEngine):
    """The whole pipeline as LlamaIndex takes one."""

    pipeline: Any

    def custom_query(self, query_str: str) -> Response:
        answer = self.pipeline.ask(query_str)
        nodes = [
            NodeWithScore(node=TextNode(text=one.text, metadata={"file": one.passage.file, "page": one.passage.page}), score=one.score)
            for one in answer.sent
        ]
        return Response(answer.text, source_nodes=nodes)
