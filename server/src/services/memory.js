// 长期记忆服务：召回 + 对话后异步抽取 / 去重 / 改口覆盖软删除。

import memoriesDAO from '../db/dao/memories.js';
import { complete } from './llm.js';
import { toBigrams } from './rag.js';

const extracting = new Set();

function jaccardOverlap(aText, bText) {
    const a = new Set(toBigrams(aText).split(/\s+/).filter((t) => t.length >= 2));
    const b = new Set(toBigrams(bText).split(/\s+/).filter((t) => t.length >= 2));
    if (!a.size || !b.size) return 0;
    let inter = 0;
    for (const t of a) if (b.has(t)) inter++;
    return inter / Math.max(a.size, b.size);
}

/** 召回与本轮最相关的长期记忆（相关性 + 重要度 + 新鲜度） */
export function retrieveMemories(userId, query = '', limit = 6) {
    const rows = memoriesDAO.listActive(userId);
    if (!rows.length) return [];

    const now = Date.now();
    return rows
        .map((m) => {
            const rel = query ? jaccardOverlap(query, m.content) : 0;
            const ageDays = Math.max(0, (now - m.updatedAt) / (24 * 3600 * 1000));
            const recency = 1 / (1 + ageDays / 30);
            const score = rel * 3 + (m.importance / 5) * 1.2 + recency * 0.5;
            return { ...m, score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
}

const EXTRACT_PROMPT =
    '你是长期记忆抽取器。根据「最新一轮对话」和「已有记忆列表」，判断是否需要新增或覆盖用户长期事实。\n' +
    '只抽取稳定事实（用户名字/称呼、喜好厌恶、重要约定、工作学习状态、长期关系等），忽略寒暄和一次性闲聊。\n' +
    '严格返回 JSON（不要 markdown 代码块）：\n' +
    '{"add":[{"content":"简短客观描述","category":"preference|fact|promise|relationship","importance":3}],"invalidateIds":[旧记忆id]}\n' +
    '规则：\n' +
    '1. 没有值得记住的新事就返回 {"add":[],"invalidateIds":[]}；\n' +
    '2. 如果用户改口推翻了已有记忆（例如以前住北京现在搬去上海），把旧记忆 id 放进 invalidateIds，新事实放进 add；\n' +
    '3. 与已有记忆重复的不要再加。';

/** 对话结束后异步抽取并更新长期记忆（按 userId 加锁） */
export async function extractMemoriesIfNeeded(userId, userText, assistantText) {
    if (!userId || [...String(userText ?? '')].length < 4) return;
    if (extracting.has(userId)) return;
    extracting.add(userId);

    try {
        const existing = memoriesDAO.listActive(userId).slice(0, 30);
        const existingText = existing.length
            ? existing.map((m) => `[id=${m.id}] (${m.category}) ${m.content}`).join('\n')
            : '（暂无）';

        const prompt =
            `已有记忆列表：\n${existingText}\n\n` +
            `最新一轮对话：\n用户：${userText}\n助手：${assistantText}`;

        const raw = await complete({
            messages: [
                { role: 'system', content: EXTRACT_PROMPT },
                { role: 'user', content: prompt },
            ],
            maxTokens: 350,
        });

        const jsonMatch = raw.match(/\{[\s\S]*\}/);
        if (!jsonMatch) return;
        const parsed = JSON.parse(jsonMatch[0]);

        if (Array.isArray(parsed.invalidateIds)) {
            for (const id of parsed.invalidateIds) {
                const num = Number(id);
                if (Number.isInteger(num) && num > 0) memoriesDAO.invalidate(num, userId);
            }
        }

        if (Array.isArray(parsed.add)) {
            for (const item of parsed.add.slice(0, 3)) {
                const content = String(item?.content ?? '').trim();
                if (!content || content.length > 120) continue;
                // 防重复写入
                const dup = existing.some((e) => jaccardOverlap(e.content, content) > 0.72);
                if (dup) continue;
                memoriesDAO.insert({
                    userId,
                    content,
                    category: ['preference', 'fact', 'promise', 'relationship'].includes(item.category)
                        ? item.category
                        : 'fact',
                    importance: item.importance,
                });
            }
        }
    } catch {
        // 抽取失败静默跳过，绝不影响正常聊天主流程
    } finally {
        extracting.delete(userId);
    }
}
