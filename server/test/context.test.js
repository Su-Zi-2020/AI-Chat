import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { dropOldestExchange, groupByDay, localDate } from '../src/services/context.js';
import { estimateTokens, estimateMessages } from '../src/services/tokens.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('dropOldestExchange: 成对丢弃最老的一问一答', () => {
    const msgs = [
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'u2' },
        { role: 'assistant', content: 'a2' },
    ];
    assert.deepEqual(dropOldestExchange(msgs), [
        { role: 'user', content: 'u2' },
        { role: 'assistant', content: 'a2' },
    ]);
});

test('dropOldestExchange: 首条残留 assistant 时连同第一组问答一并丢弃，不把 assistant 顶到最前', () => {
    const msgs = [
        { role: 'assistant', content: 'orphan' },
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'u2' },
    ];
    const next = dropOldestExchange(msgs);
    assert.equal(next[0].role, 'user');
    assert.equal(next[0].content, 'u2');
});

test('dropOldestExchange: 全是 assistant 时逐条兜底丢弃', () => {
    const msgs = [
        { role: 'assistant', content: 'a1' },
        { role: 'assistant', content: 'a2' },
    ];
    assert.deepEqual(dropOldestExchange(msgs), [{ role: 'assistant', content: 'a2' }]);
});

test('groupByDay: 按本地日期归组并保持原有顺序', () => {
    const d1a = new Date(2026, 11, 20, 9, 0, 0).getTime();
    const d1b = new Date(2026, 11, 20, 21, 0, 0).getTime();
    const d2a = new Date(2026, 11, 21, 8, 30, 0).getTime();

    assert.equal(localDate(d1a), '2026-12-20');
    const grouped = groupByDay([
        { id: 1, created_at: d1a },
        { id: 2, created_at: d1b },
        { id: 3, created_at: d2a },
    ]);

    assert.deepEqual([...grouped.keys()], ['2026-12-20', '2026-12-21']);
    assert.deepEqual(
        grouped.get('2026-12-20').map((r) => r.id),
        [1, 2],
    );
    assert.deepEqual(
        grouped.get('2026-12-21').map((r) => r.id),
        [3],
    );
});

test('KV Cache 架构红线: BEFORE_HISTORY 严禁放入动态变化块', () => {
    const src = readFileSync(join(__dirname, '../src/services/context.js'), 'utf8');
    const beforeMatch = src.match(/const\s+BEFORE_HISTORY\s*=\s*\[([^\]]+)\]/);
    const afterMatch = src.match(/const\s+AFTER_HISTORY\s*=\s*\[([^\]]+)\]/);

    assert.ok(beforeMatch, '未找到 BEFORE_HISTORY 定义');
    assert.ok(afterMatch, '未找到 AFTER_HISTORY 定义');

    const beforeBody = beforeMatch[1];
    const afterBody = afterMatch[1];

    // 静态前缀必须在 BEFORE_HISTORY
    assert.match(beforeBody, /personaBlock/);
    // 动态块绝不能放到 BEFORE_HISTORY（否则每分钟或每轮都会打碎 KV Cache）
    for (const dynamicBlock of ['sessionBlock', 'stateBlock', 'worldbookBlock', 'memoryBlock', 'tailBlock']) {
        assert.doesNotMatch(
            beforeBody,
            new RegExp(`\\b${dynamicBlock}\\b`),
            `${dynamicBlock} 是动态块，禁止放入 BEFORE_HISTORY`,
        );
        assert.match(
            afterBody,
            new RegExp(`\\b${dynamicBlock}\\b`),
            `${dynamicBlock} 应位于 AFTER_HISTORY`,
        );
    }
});

test('tokens: 中英文估算稳定且非负', () => {
    assert.equal(estimateTokens(''), 0);
    assert.ok(estimateTokens('今天加班好累啊') > 0);
    const total = estimateMessages([
        { role: 'user', content: '你好' },
        { role: 'assistant', content: 'hello world' },
    ]);
    assert.ok(total > 8);
});
