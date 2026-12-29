import test from 'node:test';
import assert from 'node:assert/strict';

import { EMOTIONS, parseEmotion } from '../../web/src/emotion-parser.js';

test('EMOTIONS 导出包含全部 7 种标准情绪', () => {
    assert.deepEqual(EMOTIONS, [
        'neutral',
        'happy',
        'shy',
        'sad',
        'angry',
        'surprised',
        'sleepy',
    ]);
});

test('7 种情绪识别：中文与英文表演标签', () => {
    assert.equal(parseEmotion('[开心] 今天天气真好').emotion, 'happy');
    assert.equal(parseEmotion('[chuckling] 你这人真有意思').emotion, 'happy');

    assert.equal(parseEmotion('[温柔地安慰] 别担心，有我在').emotion, 'shy');
    assert.equal(parseEmotion('<whisper>悄悄告诉你一个秘密</whisper>').emotion, 'shy');

    assert.equal(parseEmotion('[失落] 还是没赶上末班车').emotion, 'sad');
    assert.equal(parseEmotion('[sighing] 算了，明天再说吧').emotion, 'sad');

    assert.equal(parseEmotion('[嫌弃] 你怎么又熬夜了').emotion, 'angry');
    assert.equal(parseEmotion('[冷哼] 嘴硬也没用').emotion, 'angry');

    assert.equal(parseEmotion('[惊讶] 居然真的成功了').emotion, 'surprised');
    assert.equal(parseEmotion('[gasping] 吓我一跳').emotion, 'surprised');

    assert.equal(parseEmotion('[懒洋洋的] 好想再睡五分钟').emotion, 'sleepy');
    assert.equal(parseEmotion('[yawning] 有点困了').emotion, 'sleepy');

    assert.equal(parseEmotion('普通的一句话，没有任何表演标签').emotion, 'neutral');
});

test('首标签优先级：首个 [...] 定义主基调，未命中时回退后续标签或 <whisper>', () => {
    const primary = parseEmotion('[温柔地] 没事啦 [laughing] 别在意');
    assert.equal(primary.emotion, 'shy');
    assert.deepEqual(primary.cues, ['[温柔地]', '[laughing]']);

    const fallbackToSecond = parseEmotion('[停顿两秒] 嗯 [sighing] 还是算了');
    assert.equal(fallbackToSecond.emotion, 'sad');
    assert.deepEqual(fallbackToSecond.cues, ['[停顿两秒]', '[sighing]']);

    const fallbackToWhisper = parseEmotion('[压低声音] <whisper>这事别声张</whisper>');
    assert.equal(fallbackToWhisper.emotion, 'shy');
    assert.deepEqual(fallbackToWhisper.cues, ['[压低声音]', '<whisper>']);
});

test('强度计算：基础 0.6、<emphasis>/高强度词 0.9、<whisper>/轻度修饰词 0.45、neutral 为 0', () => {
    assert.equal(parseEmotion('没有标签的普通文本').intensity, 0);
    assert.equal(parseEmotion('[开心] 挺不错的').intensity, 0.6);

    assert.equal(parseEmotion('[开心] <emphasis>老高兴了</emphasis>').intensity, 0.9);
    assert.equal(parseEmotion('[laughing] 哈哈太离谱了').intensity, 0.9);
    assert.equal(parseEmotion('[炸毛] 谁让你动我笔记的').intensity, 0.9);
    assert.equal(parseEmotion('[gasping] 怎么会这样').intensity, 0.9);

    assert.equal(parseEmotion('[开心] <whisper>其实我挺开心的</whisper>').intensity, 0.45);
    assert.equal(parseEmotion('[带点笑意] 随便你啦').intensity, 0.45);
    assert.equal(parseEmotion('[有点失落] 没关系').intensity, 0.45);
    assert.equal(parseEmotion('[小声] 谢谢你').intensity, 0.45);
});

test('cues 按出现顺序保留原始提示片段', () => {
    const res = parseEmotion('[懒洋洋的，带点笑意] <emphasis>老高兴了</emphasis>，<whisper>你先走吧</whisper>');
    assert.equal(res.emotion, 'sleepy');
    assert.equal(res.intensity, 0.9);
    assert.deepEqual(res.cues, ['[懒洋洋的，带点笑意]', '<emphasis>', '<whisper>']);
});

test('空值与无标签兜底返回 neutral 且不抛错', () => {
    assert.deepEqual(parseEmotion(), { emotion: 'neutral', intensity: 0, cues: [] });
    assert.deepEqual(parseEmotion(''), { emotion: 'neutral', intensity: 0, cues: [] });
    assert.deepEqual(parseEmotion('   \n  '), { emotion: 'neutral', intensity: 0, cues: [] });
    assert.deepEqual(parseEmotion(null), { emotion: 'neutral', intensity: 0, cues: [] });
    assert.deepEqual(parseEmotion(undefined), { emotion: 'neutral', intensity: 0, cues: [] });
    assert.deepEqual(parseEmotion('[平淡地] 好吧'), {
        emotion: 'neutral',
        intensity: 0,
        cues: ['[平淡地]'],
    });
});
