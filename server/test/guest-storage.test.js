import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    GUEST_MODE_KEY,
    GUEST_MESSAGES_KEY,
    MAX_GUEST_MESSAGES,
    MAX_GUEST_BYTES,
    isGuestMode,
    setGuestMode,
    loadGuestMessages,
    saveGuestMessages,
    clearGuestMessages,
    sanitizeGuestMessages,
    buildGuestHistory,
} from '../../web/src/guest-storage.js';

function createMemoryStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            map.set(key, String(value));
        },
        removeItem(key) {
            map.delete(key);
        },
        _dump() {
            return Object.fromEntries(map.entries());
        },
    };
}

function makeTurns(turnCount, contentPrefix = 'msg') {
    const list = [];
    for (let i = 0; i < turnCount; i += 1) {
        list.push({ role: 'user', content: `${contentPrefix}-u-${i}`, ts: 1000 + i * 2 });
        list.push({ role: 'assistant', content: `${contentPrefix}-a-${i}`, ts: 1000 + i * 2 + 1 });
    }
    return list;
}

describe('web/src/guest-storage.js', () => {
    it('读写与移除 guest-mode 标记', () => {
        const storage = createMemoryStorage();
        assert.equal(isGuestMode(storage), false);

        assert.equal(setGuestMode(true, storage), true);
        assert.equal(storage.getItem(GUEST_MODE_KEY), '1');
        assert.equal(isGuestMode(storage), true);

        assert.equal(setGuestMode(false, storage), true);
        assert.equal(storage.getItem(GUEST_MODE_KEY), null);
        assert.equal(isGuestMode(storage), false);
    });

    it('最多保留 60 条消息，超限丢弃最旧且不残留开头孤立 assistant', () => {
        const storage = createMemoryStorage();
        // 35 轮 = 70 条，加开头 1 条用户消息使其变 71 条，验证奇数裁剪后不会以 assistant 开头
        const msgs = makeTurns(35);
        msgs.push({ role: 'user', content: 'last-user', ts: 9999 });

        assert.equal(saveGuestMessages(msgs, storage), true);
        const loaded = loadGuestMessages(storage);

        assert.ok(loaded.length <= MAX_GUEST_MESSAGES);
        assert.equal(loaded[0].role, 'user');
        assert.equal(loaded[loaded.length - 1].content, 'last-user');
    });

    it('序列化总大小不超过 128 KB，超限循环丢弃最旧并清理孤立 assistant', () => {
        const storage = createMemoryStorage();
        // 构造 30 条（15 轮），每条约 6000 字符 -> 总计 ~180 KB > 128 KB
        const big = '花'.repeat(6000);
        const msgs = [];
        for (let i = 0; i < 15; i += 1) {
            msgs.push({ role: 'user', content: `u-${i}-${big}`, ts: 2000 + i * 2 });
            msgs.push({ role: 'assistant', content: `a-${i}-${big}`, ts: 2000 + i * 2 + 1 });
        }

        assert.equal(saveGuestMessages(msgs, storage), true);
        const raw = storage.getItem(GUEST_MESSAGES_KEY);
        assert.ok(raw.length <= MAX_GUEST_BYTES, `serialized length ${raw.length} should be <= ${MAX_GUEST_BYTES}`);

        const loaded = loadGuestMessages(storage);
        assert.ok(loaded.length > 0 && loaded.length < msgs.length);
        assert.equal(loaded[0].role, 'user');
        assert.equal(loaded[loaded.length - 1].content, msgs[msgs.length - 1].content);
    });

    it('直接传入开头孤立 assistant 时自动清理', () => {
        const cleaned = sanitizeGuestMessages([
            { role: 'assistant', content: '孤立助手 1', ts: 1 },
            { role: 'assistant', content: '孤立助手 2', ts: 2 },
            { role: 'user', content: '你好', ts: 3 },
            { role: 'assistant', content: '欢迎光临', ts: 4 },
        ]);
        assert.equal(cleaned.length, 2);
        assert.equal(cleaned[0].role, 'user');
        assert.equal(cleaned[0].content, '你好');
    });

    it('过滤 isError、空消息、非法 role，并剥离临时 UI 字段', () => {
        const storage = createMemoryStorage();
        const input = [
            { role: 'system', content: 'ignore me', ts: 1 },
            { role: 'user', content: '   ', ts: 2 },
            {
                role: 'user',
                content: '今天有绣球吗？',
                ts: 100,
                playState: 'playing',
                playError: 'err',
                statusText: '已参考语料',
            },
            {
                role: 'assistant',
                content: '出错：网络断开',
                isError: true,
                ts: 101,
            },
            {
                role: 'assistant',
                content: '[微笑] 有的呀，刚进的蓝紫绣球。',
                ts: 102,
                playState: 'idle',
                playError: '',
                statusText: '已参考 语料 1',
            },
        ];

        saveGuestMessages(input, storage);
        const loaded = loadGuestMessages(storage);

        assert.equal(loaded.length, 2);
        assert.deepEqual(loaded[0], { role: 'user', content: '今天有绣球吗？', ts: 100 });
        assert.deepEqual(loaded[1], { role: 'assistant', content: '[微笑] 有的呀，刚进的蓝紫绣球。', ts: 102 });
        assert.equal('playState' in loaded[1], false);
        assert.equal('statusText' in loaded[1], false);
        assert.equal('isError' in loaded[1], false);
    });

    it('QuotaExceededError 时折半裁剪重试一次，成功则写入较新一半', () => {
        let attempts = 0;
        let savedRaw = null;
        const quotaStorage = {
            getItem(key) {
                return key === GUEST_MESSAGES_KEY ? savedRaw : null;
            },
            setItem(key, value) {
                attempts += 1;
                if (attempts === 1) {
                    const err = new Error('Quota exceeded');
                    err.name = 'QuotaExceededError';
                    throw err;
                }
                if (key === GUEST_MESSAGES_KEY) savedRaw = value;
            },
            removeItem() {},
        };

        const msgs = makeTurns(10); // 20 条
        const ok = saveGuestMessages(msgs, quotaStorage);
        assert.equal(ok, true);
        assert.equal(attempts, 2);

        const loaded = loadGuestMessages(quotaStorage);
        assert.ok(loaded.length <= 10 && loaded.length > 0);
        assert.equal(loaded[0].role, 'user');
        assert.equal(loaded[loaded.length - 1].content, 'msg-a-9');
    });

    it('QuotaExceededError 重试仍失败时静默降级不抛错', () => {
        let attempts = 0;
        const alwaysFullStorage = {
            getItem() { return null; },
            setItem() {
                attempts += 1;
                const err = new Error('Quota exceeded');
                err.name = 'QuotaExceededError';
                throw err;
            },
            removeItem() {},
        };

        const ok = saveGuestMessages(makeTurns(5), alwaysFullStorage);
        assert.equal(ok, false);
        assert.equal(attempts, 2);
    });

    it('损坏 JSON 或非数组数据时安全回退为空数组', () => {
        const broken = createMemoryStorage({ [GUEST_MESSAGES_KEY]: '{not valid json' });
        assert.deepEqual(loadGuestMessages(broken), []);

        const nonArray = createMemoryStorage({ [GUEST_MESSAGES_KEY]: '{"role":"user"}' });
        assert.deepEqual(loadGuestMessages(nonArray), []);
    });

    it('clearGuestMessages 仅清空消息不影响 guest-mode', () => {
        const storage = createMemoryStorage();
        setGuestMode(true, storage);
        saveGuestMessages(makeTurns(2), storage);

        assert.equal(clearGuestMessages(storage), true);
        assert.deepEqual(loadGuestMessages(storage), []);
        assert.equal(isGuestMode(storage), true);
    });

    it('buildGuestHistory 返回最近 ≤ 20 条、仅 { role, content }、过滤错误与孤立 assistant', () => {
        const msgs = [
            ...makeTurns(12), // 24 条
            { role: 'assistant', content: '出错：限流', isError: true, ts: 999 },
            { role: 'user', content: '   ', ts: 1000 },
        ];

        const history = buildGuestHistory(msgs);
        assert.equal(history.length, 20);
        assert.equal(history[0].role, 'user');
        assert.deepEqual(Object.keys(history[0]).sort(), ['content', 'role']);
        assert.equal(history[history.length - 1].content, 'msg-a-11');

        // 自定义奇数上限（如 3 条）时，截出 [assistant, user, assistant] 后应自动丢弃开头孤立 assistant
        const oddHistory = buildGuestHistory(makeTurns(5), 3);
        assert.equal(oddHistory.length, 2);
        assert.equal(oddHistory[0].role, 'user');
        assert.equal(oddHistory[1].role, 'assistant');
    });
});
