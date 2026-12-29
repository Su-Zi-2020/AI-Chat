// 导入 bili-data 清洗后的三段式 QA 语料至 SQLite（corpus_chunks + corpus_fts）。
// 默认读取 ../bili-data/data/output/qa-pairs/（389 个文件，已拆清 question + answer 且 ok:true），
// 仅拿观众问题 question 建检索索引，命中后把主播原话 answer 注入上下文参考。
//
// 运行：npm run corpus:import（需先 npm run db:init）

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config/index.js';
import { getDatabase } from '../src/db/index.js';
import { computeEmbedding, embedTexts, toBigrams } from '../src/services/rag.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_SOURCE = resolve(ROOT, '../bili-data/data/output/qa-pairs');
const sourcePath = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_SOURCE;

if (!existsSync(sourcePath)) {
    console.error(`未找到语料路径：${sourcePath}`);
    process.exit(1);
}

// 顺手复用的轻量常见误识别清洗（兜底历史 sc_three 里残留的同音错字）
const QUICK_FIX = [
    ['明前乃绿', '明前奶绿'],
    ['乃绿', '奶绿'],
    ['奈绿', '奶绿'],
    ['乃神', '奶神'],
    ['奈神', '奶神'],
    ['楠姐', '奶姐'],
    ['南姐', '奶姐'],
    ['奈姐', '奶姐'],
    ['雷姐', '奶姐'],
    ['梅姐', '奶姐'],
];

function cleanText(s = '') {
    let out = String(s).trim();
    for (const [from, to] of QUICK_FIX) {
        if (out.includes(from)) out = out.split(from).join(to);
    }
    return out;
}

function collectRows(targetPath) {
    const st = statSync(targetPath);
    if (st.isFile()) {
        const arr = JSON.parse(readFileSync(targetPath, 'utf8'));
        return Array.isArray(arr) ? arr : [];
    }

    const out = [];
    const files = readdirSync(targetPath)
        .filter((f) => f.endsWith('.json') && f !== 'index.json')
        .sort();

    for (const f of files) {
        const j = JSON.parse(readFileSync(join(targetPath, f), 'utf8'));
        const turns = Array.isArray(j.turns) ? j.turns : [];
        turns.forEach((t, idx) => {
            if (!t.ok) return;
            const question = cleanText(t.question);
            const answer = cleanText(t.answer);
            // 过滤过短无意义或过长念经型回复（过长不利于 RAG 注入）
            if ([...question].length < 4 || [...answer].length < 4 || [...answer].length > 180) return;
            out.push({
                file: j.file || f,
                turnIdx: idx,
                tags: [],
                queryText: question,
                answerText: answer,
            });
        });
    }
    return out;
}

const rows = collectRows(sourcePath);
if (!rows.length) {
    console.error('没有可导入的有效语料');
    process.exit(1);
}

const db = getDatabase();
const now = Date.now();

const insertChunk = db.prepare(`
    INSERT INTO corpus_chunks (source_file, turn_idx, tags, query_text, answer_text, bigram_text, embedding_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
const insertFts = db.prepare(`
    INSERT INTO corpus_fts (chunk_id, tags, bigram_text)
    VALUES (?, ?, ?)
`);

const useRemote = Boolean(config.embedding.apiKey);
const BATCH_SIZE = 32;
const embeddings = new Array(rows.length);

if (useRemote) {
    console.log(`使用在线语义模型 ${config.embedding.model}（${config.embedding.baseUrl}）批量计算 ${rows.length} 条向量…`);
    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
        const batch = rows.slice(i, i + BATCH_SIZE);
        const texts = batch.map((item) => item.queryText ?? cleanText(item.question ?? item.scLine));
        const vecs = await embedTexts(texts, { timeoutMs: 30_000 });
        for (let j = 0; j < vecs.length; j++) embeddings[i + j] = vecs[j];
        if ((i / BATCH_SIZE) % 10 === 0 || i + BATCH_SIZE >= rows.length) {
            console.log(`  进度：${Math.min(i + BATCH_SIZE, rows.length)} / ${rows.length}`);
        }
    }
} else {
    console.log('未配置 EMBEDDING_API_KEY，使用本地 128 维哈希向量离线导入…');
    for (let i = 0; i < rows.length; i++) {
        const q = rows[i].queryText ?? cleanText(rows[i].question ?? rows[i].scLine);
        embeddings[i] = computeEmbedding(q);
    }
}

const tx = db.transaction((items) => {
    db.prepare('DELETE FROM corpus_fts').run();
    db.prepare('DELETE FROM corpus_chunks').run();

    let count = 0;
    for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const queryText = item.queryText ?? cleanText(item.question ?? item.scLine);
        const answerText = item.answerText ?? cleanText(item.answer);
        if (!queryText || !answerText) continue;

        const tagsArr = Array.isArray(item.tags) ? item.tags : [];
        // 只用「观众问题 queryText」建索引与向量，匹配用户本轮输入更精准
        const bigramText = toBigrams(queryText);
        const emb = embeddings[idx];

        const info = insertChunk.run(
            String(item.file ?? 'unknown'),
            Number(item.turnIdx ?? 0),
            JSON.stringify(tagsArr),
            queryText,
            answerText,
            bigramText,
            JSON.stringify(emb),
            now,
        );
        insertFts.run(info.lastInsertRowid, tagsArr.join(' '), bigramText);
        count++;
    }
    return count;
});

const imported = tx(rows);
const dim = embeddings[0]?.length ?? 0;
console.log(`已导入 ${imported} 条高质量三段式 QA 语料（向量维度：${dim}）至 corpus_chunks & corpus_fts（来源：${sourcePath}）`);
