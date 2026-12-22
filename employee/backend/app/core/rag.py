"""Policy RAG over policy_chunks. Gemini embeddings when available, otherwise a deterministic local
hashed bag-of-words embedding so retrieval works offline. Uses pgvector <=> when installed,
else the cgs_cosine_similarity() SQL function over DOUBLE PRECISION[]."""
import hashlib
import math
import re

from . import ai
from .db import DB

LOCAL_MODEL = "local-hash-256"
DIM = 256
STOP = set("a an the of to and or in on for is are be by with as at from that this it its may can will shall must per any all not no".split())


def _tokens(text: str) -> list[str]:
    toks = [t.rstrip("s") if len(t) > 4 else t for t in re.findall(r"[a-z0-9]+", text.lower()) if t not in STOP]
    return toks + [f"{a}_{b}" for a, b in zip(toks, toks[1:])]


def local_embed(text: str) -> list[float]:
    vec = [0.0] * DIM
    for t in _tokens(text):
        h = int(hashlib.md5(t.encode()).hexdigest(), 16)
        vec[h % DIM] += 1.0 if (h >> 9) & 1 else -1.0
    n = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / n for v in vec]


def chunk_policy(content: str, max_chars: int = 1100) -> list[tuple[str, str]]:
    """Split markdown on '## ' headings, then on paragraphs if a section is long."""
    chunks, section, buf = [], "Overview", []

    def flush():
        body = "\n".join(buf).strip()
        if not body:
            return
        paras, cur = body.split("\n\n"), ""
        for p in paras:
            if cur and len(cur) + len(p) > max_chars:
                chunks.append((section, cur.strip()))
                cur = ""
            cur += p + "\n\n"
        if cur.strip():
            chunks.append((section, cur.strip()))

    for line in content.splitlines():
        if line.startswith("## "):
            flush()
            section, buf = line[3:].strip(), []
        elif not line.startswith("# "):
            buf.append(line)
    flush()
    return chunks


async def embed_texts(texts: list[str]) -> tuple[list[list[float]], str]:
    vecs = await ai.embed(texts) if ai.enabled() else None
    if vecs and len(vecs) == len(texts):
        return vecs, ai.settings.gemini_embedding_model
    return [local_embed(t) for t in texts], LOCAL_MODEL


async def reindex_policy(db: DB, policy_id: int) -> dict:
    pol = await db.one("SELECT id, title, content FROM hr_policies WHERE id = :i", i=policy_id)
    chunks = chunk_policy(pol["content"])
    vecs, model = await embed_texts([f"{pol['title']} - {s}\n{c}" for s, c in chunks])
    await db.exec("DELETE FROM policy_chunks WHERE policy_id = :i", i=policy_id)
    for idx, ((section, content), vec) in enumerate(zip(chunks, vecs)):
        await db.exec(
            "INSERT INTO policy_chunks (policy_id, chunk_index, section, content, embedding, embedding_model)"
            " VALUES (:p, :i, :s, :c, CAST(:e AS double precision[]), :m)",
            p=policy_id, i=idx, s=section, c=content, e=vec, m=model,
        )
    return {"policy_id": policy_id, "chunks": len(chunks), "embedding_model": model}


# Vector-only matches below these are noise ('hello' must not return a policy excerpt). Local hash vectors of unrelated
# text score up to ~0.27; dense Gemini vectors have a higher floor. ponytail: 0.6 is a guess, tune once a key is set.
SIM_MIN = {LOCAL_MODEL: 0.3}
DENSE_SIM_MIN = 0.6


async def _search_model(db: DB, query: str, model: str, qv: list[float] | None, has_vector: bool, k: int) -> list[dict]:
    if qv is None:   # stored with Gemini but Gemini unavailable now -> full-text only for these chunks
        sim, param = "CAST(0 AS double precision)", None
    elif has_vector:
        sim, param = "1 - (c.embedding_vec <=> CAST(CAST(:qv AS text) AS vector))", str(qv)
    else:
        sim, param = "cgs_cosine_similarity(c.embedding, CAST(:qv AS double precision[]))", qv
    params = {"q": query, "m": model, "k": k} | ({"qv": param} if qv is not None else {})
    # Hybrid retrieval: vector similarity + full-text rank (OR over the question's stemmed terms).
    return await db.all(
        "WITH q AS (SELECT CAST(nullif(replace(CAST(plainto_tsquery('english', :q) AS text), '&', '|'), '') AS tsquery) AS tq),"
        f" s AS (SELECT p.title AS policy, p.code, c.section, c.content, {sim} AS similarity,"
        "  coalesce(ts_rank(to_tsvector('english', p.title || ' ' || c.section || ' ' || c.content), q.tq), 0) AS text_rank"
        "  FROM policy_chunks c JOIN hr_policies p ON p.id = c.policy_id CROSS JOIN q WHERE c.embedding_model = :m)"
        " SELECT *, similarity + 10 * text_rank AS score FROM s WHERE text_rank > 0 OR similarity >= CAST(:smin AS double precision)"
        " ORDER BY score DESC LIMIT :k", smin=SIM_MIN.get(model, DENSE_SIM_MIN), **params)


async def search(db: DB, query: str, k: int = 4) -> list[dict]:
    """Relevant chunks only (lexical match or strong vector match), across every embedding model present:
    each model's chunks are scored with a query vector from that same model, then merged by score."""
    models = [r["embedding_model"] for r in await db.all("SELECT DISTINCT embedding_model FROM policy_chunks")]
    has_vector = await db.val("SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector')") if models else False
    rows: list[dict] = []
    for m in models:
        qv = local_embed(query) if m == LOCAL_MODEL else ((await ai.embed([query], model=m)) or [None])[0]
        rows += await _search_model(db, query, m, qv, has_vector, k)
    return sorted(rows, key=lambda r: -float(r["score"] or 0))[:k]


async def answer(db: DB, question: str) -> dict:
    hits = await search(db, question)
    citations = [{"policy": h["policy"], "section": h["section"], "score": round(float(h["score"] or 0), 3)} for h in hits]
    context = "\n\n".join(f"[{h['policy']} § {h['section']}]\n{h['content']}" for h in hits)
    text = await ai.generate(
        f"Policy excerpts:\n{context}\n\nEmployee question: {question}",
        system=("You are the Creative Genius Solutions HR policy assistant. Answer ONLY from the excerpts. "
                "Cite sections inline like [Leave Policy § Earned Leave]. If the answer isn't in the excerpts, say so "
                "and suggest raising an HR helpdesk ticket. Be concise; use INR (₹) and IST."),
    )
    if text:
        return {"answer": text, "citations": citations, "ai_mode": "gemini"}
    if not hits:
        return {"answer": "I couldn't find that in the HR policies. Please raise an HR helpdesk ticket.",
                "citations": [], "ai_mode": "fallback"}
    top = hits[0]
    excerpt = top["content"][:700]
    return {"answer": f"From **{top['policy']} § {top['section']}**:\n\n{excerpt}", "citations": citations,
            "ai_mode": "fallback", "notice": ai.FALLBACK_NOTICE if not ai.enabled() else None}
