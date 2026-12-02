import os
import json
import logging
import tempfile
from typing import List, Dict, Any, Optional

from backend.rag.document_loader import DocumentLoader
from backend.rag.chunker import TextChunker
from backend.retrieval.contextual_retrieval import detect_context, meaningful_words, CONTEXT_MAP, keyword_matches
from backend.config import is_gemini_configured

logger = logging.getLogger("self_learning_agent.rag")

RAG_STORAGE_FILE = "data/rag_store.json"


class RAGPipeline:
    """
    RAG Pipeline Component: Main Orchestrator.
    Separates Document Ingestion from Query Retrieval.
    """
    def __init__(
        self,
        chunk_size: int = 500,
        chunk_overlap: int = 100,
        storage_file: Optional[str] = None,
    ):
        self.loader = DocumentLoader()
        self.chunker = TextChunker(chunk_size=chunk_size, chunk_overlap=chunk_overlap)
        self._storage_file = storage_file
        self.store = self._load_store()

    @property
    def storage_file(self) -> str:
        return self._storage_file or os.getenv("RAG_STORAGE_FILE", RAG_STORAGE_FILE)

    def _load_store(self) -> List[Dict[str, Any]]:
        path = self.storage_file
        if not os.path.exists(path):
            return []
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, list) else []
        except (json.JSONDecodeError, OSError):
            return []

    def _save_store(self) -> None:
        path = self.storage_file
        dir_name = os.path.dirname(path) or "."
        os.makedirs(dir_name, exist_ok=True)
        temp_fd, temp_path = tempfile.mkstemp(dir=dir_name, prefix="rag_", suffix=".tmp")
        try:
            with open(temp_fd, "w", encoding="utf-8") as f:
                json.dump(self.store, f, indent=2, ensure_ascii=False)
            os.replace(temp_path, path)
        except Exception as e:
            if os.path.exists(temp_path):
                try:
                    os.remove(temp_path)
                except OSError:
                    pass
            raise e

    def ingest_document(self, file_path: str) -> bool:
        """
        DOCUMENT -> LOAD -> CHUNK -> GEMINI EMBEDDING -> LOCAL VECTOR STORAGE
        """
        try:
            doc = self.loader.load(file_path)
        except Exception as e:
            logger.error(f"Error loading {file_path}: {e}")
            return False

        file_name = doc["filename"]
        if any(chunk.get("source") == file_name for chunk in self.store):
            logger.info(f"Document {file_name} is already ingested. Skipping.")
            return True

        chunks = self.chunker.chunk_document(doc)
        if not chunks:
            logger.warning(f"No extractable chunks in {file_path}.")
            return False

        if not is_gemini_configured():
            logger.warning("Gemini is not configured; cannot generate embeddings for ingestion.")
            return False

        from backend.retrieval.embeddings import get_embeddings
        texts_to_embed = [c["text"] for c in chunks]
        try:
            vectors = get_embeddings(texts_to_embed)
        except Exception as e:
            logger.error(f"Error generating embeddings for {file_path}: {e}")
            return False

        for i, chunk in enumerate(chunks):
            chunk["embedding"] = vectors[i]
            self.store.append(chunk)

        self._save_store()
        logger.info(f"Successfully ingested {len(chunks)} chunks from {doc['filename']}")
        return True

    def query(self, query_text: str, top_k: int = 3, top_n_candidates: int = 10) -> List[Dict[str, Any]]:
        """
        QUERY -> EMBEDDING -> SEMANTIC SIMILARITY -> CANDIDATE CHUNKS -> CONTEXTUAL RERANKING -> TOP RELEVANT CHUNKS
        """
        if not query_text or not query_text.strip() or not self.store:
            return []

        if not is_gemini_configured():
            logger.debug("Gemini not configured; falling back to text matching for RAG query.")
            return self._fallback_text_query(query_text, top_k)

        from backend.retrieval.embeddings import get_embedding
        from backend.retrieval.semantic_search import cosine_similarity

        try:
            query_vector = get_embedding(query_text)
        except Exception as e:
            logger.warning(f"Error generating query embedding ({e}); falling back to text matching.")
            return self._fallback_text_query(query_text, top_k)

        scored_chunks = []
        for chunk in self.store:
            if "embedding" not in chunk or not chunk["embedding"]:
                continue
            sim = cosine_similarity(query_vector, chunk["embedding"])
            scored_chunks.append({
                "chunk": chunk,
                "semantic_score": sim
            })

        scored_chunks.sort(key=lambda x: x["semantic_score"], reverse=True)
        candidates = scored_chunks[:top_n_candidates]
        if not candidates:
            return self._fallback_text_query(query_text, top_k)

        detected_contexts = detect_context(query_text)
        query_words = meaningful_words(query_text)

        reranked = []
        for c in candidates:
            chunk_data = c["chunk"]
            text_content = chunk_data.get("text", "").lower()
            content_words = meaningful_words(text_content)

            raw_context = len(query_words & content_words) * 2.0
            for context in detected_contexts:
                context_keywords = CONTEXT_MAP.get(context, [])
                if any(keyword_matches(text_content, k) for k in context_keywords):
                    raw_context += 10.0

            c["raw_context"] = raw_context
            reranked.append(c)

        max_context = max([c["raw_context"] for c in reranked]) if reranked else 0.0
        SEMANTIC_WEIGHT = 0.6
        CONTEXT_WEIGHT = 0.4

        final_results = []
        for c in reranked:
            context_score = (c["raw_context"] / max_context) if max_context > 0 else 0.0
            final_score = (SEMANTIC_WEIGHT * c["semantic_score"]) + (CONTEXT_WEIGHT * context_score)
            final_results.append({
                "text": c["chunk"]["text"],
                "source": c["chunk"]["source"],
                "chunk_id": c["chunk"]["chunk_id"],
                "semantic_score": c["semantic_score"],
                "final_score": final_score
            })

        final_results.sort(key=lambda x: x["final_score"], reverse=True)
        return final_results[:top_k]

    def _fallback_text_query(self, query_text: str, top_k: int) -> List[Dict[str, Any]]:
        query_words = meaningful_words(query_text)
        if not query_words:
            return []
        matches = []
        for chunk in self.store:
            text = chunk.get("text", "")
            words = meaningful_words(text)
            overlap = len(query_words & words)
            if overlap > 0:
                matches.append({
                    "text": text,
                    "source": chunk.get("source", "unknown"),
                    "chunk_id": chunk.get("chunk_id", 0),
                    "semantic_score": 0.0,
                    "final_score": float(overlap),
                })
        matches.sort(key=lambda x: x["final_score"], reverse=True)
        return matches[:top_k]
