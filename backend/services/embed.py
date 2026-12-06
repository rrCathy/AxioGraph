"""Embeddings via the same FreeLLMAPI gateway used for chat.

Powers semantic node search. The gateway routes FREEAPI_EMBEDDING_MODEL
(default "auto") to bge-m3, 1024 dims — verified stable across calls
(cos 0.999998 between repeated invocations, only bf16 jitter).

Auth note: the embeddings route requires an API key even when chat does
not, so FREEAPI_API_KEY must be set in backend/.env.
"""

import math

from config import settings

_client = None


def _get_client():
    global _client
    if _client is None:
        from services.llm import _make_client  # loopback proxy bypass + retries

        _client = _make_client(settings.freeapi_api_key, settings.freeapi_base_url)
    return _client


def embed_texts(texts: list[str], batch_size: int = 32) -> list[list[float]]:
    """Embed a list of texts, in gateway-friendly batches. Order preserved."""
    if not texts:
        return []
    client = _get_client()
    out: list[list[float]] = []
    for i in range(0, len(texts), batch_size):
        batch = texts[i:i + batch_size]
        resp = client.embeddings.create(
            model=settings.freeapi_embedding_model, input=batch)
        data = sorted(resp.data, key=lambda d: d.index)
        if len(data) != len(batch):
            raise RuntimeError(
                f"embedding gateway returned {len(data)} vectors for {len(batch)} inputs")
        out.extend(d.embedding for d in data)
    return out


def cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0 or nb == 0:
        return 0.0
    return dot / (na * nb)
