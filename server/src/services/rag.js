// 轻量混合检索 RAG（SQLite FTS5 BM25 + 内存向量余弦 + RRF 融合）。
// 支持 OpenAI 兼容 Embedding API（如 BAAI/bge-m3，1024 维）；未配置 key 时自动降级本地 128 维哈希向量。

import { config } from '../config/index.js';
import { getDatabase } from '../db/index.js';

const HASH_DIM = 128;
const RRF_K = 60;

/** 提取中英文词元 + 2-gram，解决 SQLite FTS5 默认 unicode61 不切分中文整句的问题 */
export function toBigrams(text = '') {
    const cleaned = String(text)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
    if (!cleaned) return '';

    const tokens = [];
    for (const part of cleaned.split(/\s+/)) {
        if (!part) continue;
        if (/^[a-z0-9]+$/i.test(part)) {
            tokens.push(part);
            continue;
        }
        const chars = [...part];
        for (let i = 0; i < chars.length; i++) {
            tokens.push(chars[i]);
            if (i + 1 < chars.length) tokens.push(chars[i] + chars[i + 1]);
        }
    }
    return tokens.join(' ');
}

function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

function normalizeVector(arr) {
    let norm = 0;
    for (let i = 0; i < arr.length; i++) norm += arr[i] * arr[i];
    norm = Math.sqrt(norm);
    if (norm === 0) return Array.from(arr);
    const out = new Array(arr.length);
    for (let i = 0; i < arr.length; i++) out[i] = Number((arr[i] / norm).toFixed(6));
    return out;
}

/** 确定性 128 维字符 n-gram 特征向量（L2 归一化），无 API key 时的离线兜底方案 */
export function computeEmbedding(text = '') {
    const vec = new Float32Array(HASH_DIM);
    const cleaned = String(text).toLowerCase().replace(/\s+/g, '');
    const chars = [...cleaned];
    if (!chars.length) return Array.from(vec);

    for (let i = 0; i < chars.length; i++) {
        vec[fnv1a(`1:${chars[i]}`) % HASH_DIM] += 0.5;
        if (i + 1 < chars.length) vec[fnv1a(`2:${chars[i]}${chars[i + 1]}`) % HASH_DIM] += 1.0;
        if (i + 2 < chars.length) vec[fnv1a(`3:${chars[i]}${chars[i + 1]}${chars[i + 2]}`) % HASH_DIM] += 1.2;
    }
    return normalizeVector(vec);
}

/** 调用 OpenAI 兼容 /embeddings 接口（如 BAAI/bge-m3）批量生成归一化语义向量 */
export async function embedTexts(texts, { timeoutMs = 15_000 } = {}) {
    const { apiKey, baseUrl, model } = config.embedding;
    if (!apiKey) return texts.map((t) => computeEmbedding(t));

    const res = await fetch(`${baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model, input: texts }),
        signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 200);
        throw new Error(`Embedding HTTP ${res.status}: ${detail}`);
    }

    const json = await res.json();
    const list = (json.data ?? []).sort((a, b) => a.index - b.index);
    if (list.length !== texts.length) {
        throw new Error(`Embedding 返回条数不匹配：期望 ${texts.length}，实际 ${list.length}`);
    }
    return list.map((item) => normalizeVector(item.embedding));
}

function cosineSimilarity(a, b) {
    let dot = 0;
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) dot += a[i] * b[i];
    return dot;
}

let corpusCache = null;

function loadCorpusCache() {
    if (corpusCache) return corpusCache;
    const db = getDatabase();
    try {
        const rows = db
            .prepare(`SELECT id, tags, query_text AS queryText, answer_text AS answerText, embedding_json AS emb FROM corpus_chunks`)
            .all();
        corpusCache = rows.map((r) => ({
            id: r.id,
            tags: r.tags,
            queryText: r.queryText,
            answerText: r.answerText,
            emb: JSON.parse(r.emb || '[]'),
        }));
    } catch {
        corpusCache = [];
    }
    return corpusCache;
}

/**
 * 混合检索：FTS5 BM25 Top-15 + 内存向量余弦 Top-15 → RRF 融合取 Top-K。
 * 向量维度自动匹配库中存的维度（真 bge-m3 1024 维或兜底 128 维），外部 API 异常时自动降级 BM25。
 */
export async function retrieveCorpus(query, topK = 3) {
    const items = loadCorpusCache();
    if (!items.length || !query?.trim()) return [];

    const db = getDatabase();
    const byId = new Map(items.map((item) => [item.id, item]));
    const rrfScores = new Map();

    // 1. 关键词路（SQLite FTS5 BM25）
    const bigrams = toBigrams(query);
    const terms = [...new Set(bigrams.split(/\s+/).filter((t) => t.length >= 2))].slice(0, 12);
    if (terms.length) {
        const matchExpr = terms.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
        try {
            const ftsRows = db
                .prepare(
                    `SELECT chunk_id AS id, bm25(corpus_fts) AS rank
                     FROM corpus_fts
                     WHERE corpus_fts MATCH ?
                     ORDER BY rank
                     LIMIT 15`,
                )
                .all(matchExpr);
            ftsRows.forEach((row, idx) => {
                rrfScores.set(row.id, (rrfScores.get(row.id) ?? 0) + 1 / (RRF_K + idx + 1));
            });
        } catch {
            // FTS 语法异常时跳过关键词路
        }
    }

    // 2. 向量语义路（内存余弦相似度）
    const storedDim = items[0]?.emb?.length ?? 0;
    let qEmb = null;
    if (storedDim === HASH_DIM) {
        qEmb = computeEmbedding(query);
    } else if (storedDim > 0 && config.embedding.apiKey) {
        try {
            [qEmb] = await embedTexts([query], { timeoutMs: 3500 });
        } catch (e) {
            console.warn('[rag] 在线 Embedding 失败，已降级为纯 FTS5 检索:', e.message);
        }
    }

    if (qEmb && qEmb.length === storedDim) {
        const minSim = storedDim === HASH_DIM ? 0.12 : 0.35;
        const vecRanked = items
            .map((item) => ({ id: item.id, sim: cosineSimilarity(qEmb, item.emb) }))
            .filter((r) => r.sim > minSim)
            .sort((a, b) => b.sim - a.sim)
            .slice(0, 15);

        vecRanked.forEach((row, idx) => {
            rrfScores.set(row.id, (rrfScores.get(row.id) ?? 0) + 1 / (RRF_K + idx + 1));
        });
    }

    // 3. RRF 融合排序
    return [...rrfScores.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, topK)
        .map(([id, score]) => {
            const item = byId.get(id);
            return item ? { ...item, score: Number(score.toFixed(4)) } : null;
        })
        .filter(Boolean);
}
