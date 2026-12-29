import test from 'node:test';
import assert from 'node:assert/strict';

import { cleanTtsText } from '../src/services/tts.js';
import { stripDeliveryCues } from '../../web/src/delivery-cues.js';

test('cleanTtsText: 舞台词转感叹词、去动作括号和 Markdown，但必须保留表演标签', () => {
    const raw = '[懒洋洋的]（笑）**太离谱了**（摆手）<emphasis>真的绝了</emphasis> `code`';
    const cleaned = cleanTtsText(raw);

    assert.match(cleaned, /^\[懒洋洋的\]/);
    assert.match(cleaned, /哈哈哈/);
    assert.match(cleaned, /<emphasis>真的绝了<\/emphasis>/);
    assert.doesNotMatch(cleaned, /摆手/);
    assert.doesNotMatch(cleaned, /\*\*|`/);
});

test('cleanTtsText: 连续重复感叹词自动折叠', () => {
    assert.equal(cleanTtsText('（叹气）（叹气）算了'), '唉算了');
});

test('双通道对照: 前端 stripDeliveryCues 剥离表演提示，保留正文台词', () => {
    const raw = '[懒洋洋的，带点笑意] <emphasis>老高兴了</emphasis>，<whisper>你先走吧</whisper>';
    const display = stripDeliveryCues(raw);

    assert.equal(display, '老高兴了，你先走吧');
    assert.doesNotMatch(display, /懒洋洋|emphasis|whisper/);
});
