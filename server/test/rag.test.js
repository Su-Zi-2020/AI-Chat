import test from 'node:test';
import assert from 'node:assert/strict';

import { toBigrams, computeEmbedding } from '../src/services/rag.js';

function dot(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
}

test('toBigrams: 中文切单字和 2-gram，英文数字保持整体', () => {
    const out = toBigrams('今天加班 DeepSeek 123！');
    const tokens = out.split(' ');

    assert.ok(tokens.includes('今天'));
    assert.ok(tokens.includes('天加'));
    assert.ok(tokens.includes('加班'));
    assert.ok(tokens.includes('deepseek'));
    assert.ok(tokens.includes('123'));
});

test('computeEmbedding: 确定性 128 维 L2 归一化，相似句相似度更高', () => {
    const empty = computeEmbedding('   ');
    assert.equal(empty.length, 128);
    assert.equal(dot(empty, empty), 0);

    const v1 = computeEmbedding('今天加班好累啊');
    const v2 = computeEmbedding('今天加班真的好累');
    const v3 = computeEmbedding('明天去公园看樱花');

    assert.equal(v1.length, 128);
    assert.ok(Math.abs(Math.sqrt(dot(v1, v1)) - 1) < 1e-4, '向量应经过 L2 归一化');
    assert.deepEqual(v1, computeEmbedding('今天加班好累啊'), '相同输入向量应完全一致');
    assert.ok(dot(v1, v2) > dot(v1, v3), '相近文本的余弦相似度应高于无关文本');
});
