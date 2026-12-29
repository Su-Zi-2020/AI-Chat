// 游客模式本地存储纯函数封装：所有函数支持注入 storage 对象，便于 Node 离线单测。

export const GUEST_MODE_KEY = 'guest-mode';
export const GUEST_MESSAGES_KEY = 'guest-messages-v1';
export const MAX_GUEST_MESSAGES = 60;
export const MAX_GUEST_BYTES = 128 * 1024; // 131,072 字符
export const DEFAULT_MAX_HISTORY_MESSAGES = 20;

function getDefaultStorage() {
    try {
        return typeof globalThis !== 'undefined' ? globalThis.localStorage ?? null : null;
    } catch {
        return null;
    }
}

function isQuotaError(err) {
    if (!err) return false;
    return (
        err.name === 'QuotaExceededError'
        || err.name === 'NS_ERROR_DOM_QUOTA_REACHED'
        || err.code === 22
        || err.code === 1014
    );
}

function dropLeadingAssistants(list) {
    while (list.length > 0 && list[0].role === 'assistant') {
        list.shift();
    }
}

/**
 * 清洗并裁剪消息列表：
 * - 过滤 isError: true、空内容、非法 role（仅允许 user / assistant）
 * - 仅保留纯净持久化字段 { role, content, ts }
 * - 保证条数 <= maxMessages 且 JSON 序列化长度 <= maxChars
 * - 丢弃最旧消息时若首条残余 assistant 一并丢弃
 */
export function sanitizeGuestMessages(
    rawList,
    { maxMessages = MAX_GUEST_MESSAGES, maxChars = MAX_GUEST_BYTES } = {},
) {
    if (!Array.isArray(rawList)) return [];

    const now = Date.now();
    const list = [];
    for (const item of rawList) {
        if (!item || typeof item !== 'object') continue;
        if (item.isError === true) continue;
        if (item.role !== 'user' && item.role !== 'assistant') continue;
        if (typeof item.content !== 'string' || item.content.trim().length === 0) continue;

        list.push({
            role: item.role,
            content: item.content,
            ts: typeof item.ts === 'number' && Number.isFinite(item.ts) ? item.ts : now,
        });
    }

    dropLeadingAssistants(list);

    const limit = Math.max(0, Number(maxMessages) || 0);
    while (list.length > limit) {
        list.shift();
        dropLeadingAssistants(list);
    }

    const charLimit = Math.max(2, Number(maxChars) || 0);
    while (list.length > 0 && JSON.stringify(list).length > charLimit) {
        list.shift();
        dropLeadingAssistants(list);
    }

    return list;
}

/** 当前是否处于游客模式 */
export function isGuestMode(storage = getDefaultStorage()) {
    try {
        return storage?.getItem(GUEST_MODE_KEY) === '1';
    } catch {
        return false;
    }
}

/** 设置或退出游客模式标记 */
export function setGuestMode(enabled, storage = getDefaultStorage()) {
    try {
        if (!storage) return false;
        if (enabled) {
            storage.setItem(GUEST_MODE_KEY, '1');
        } else {
            storage.removeItem(GUEST_MODE_KEY);
        }
        return true;
    } catch {
        return false;
    }
}

/** 从本地存储读取游客消息；JSON 损坏或非数组时安全回退 [] */
export function loadGuestMessages(storage = getDefaultStorage(), opts = {}) {
    try {
        const raw = storage?.getItem(GUEST_MESSAGES_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return sanitizeGuestMessages(parsed, opts);
    } catch {
        return [];
    }
}

/**
 * 持久化游客消息。
 * 遇到 QuotaExceededError 时自动折半裁剪并重试一次，仍失败则静默降级不抛错。
 */
export function saveGuestMessages(messages, storage = getDefaultStorage(), opts = {}) {
    const sanitized = sanitizeGuestMessages(messages, opts);
    if (!storage) return false;

    try {
        storage.setItem(GUEST_MESSAGES_KEY, JSON.stringify(sanitized));
        return true;
    } catch (err) {
        if (!isQuotaError(err)) return false;

        const halfStart = Math.ceil(sanitized.length / 2);
        const halved = sanitized.slice(halfStart);
        dropLeadingAssistants(halved);
        try {
            storage.setItem(GUEST_MESSAGES_KEY, JSON.stringify(halved));
            return true;
        } catch {
            return false;
        }
    }
}

/** 清空本地游客消息（不影响 guest-mode 标记） */
export function clearGuestMessages(storage = getDefaultStorage()) {
    try {
        if (!storage) return false;
        storage.removeItem(GUEST_MESSAGES_KEY);
        return true;
    } catch {
        return false;
    }
}

/**
 * 构造发送给后端 /api/chat/guest 的 history：
 * - 过滤 isError 与空消息
 * - 仅保留 { role, content }
 * - 最多取最近 maxMessages 条（默认 20 条），且不以孤立 assistant 开头
 */
export function buildGuestHistory(
    messages,
    maxMessages = DEFAULT_MAX_HISTORY_MESSAGES,
    maxTotalChars = 16000,
) {
    if (!Array.isArray(messages)) return [];
    const limit = Math.max(0, Number(maxMessages) || 0);
    if (limit === 0) return [];

    const valid = [];
    for (const item of messages) {
        if (!item || typeof item !== 'object') continue;
        if (item.isError === true) continue;
        if (item.role !== 'user' && item.role !== 'assistant') continue;
        if (typeof item.content !== 'string' || item.content.trim().length === 0) continue;
        valid.push({ role: item.role, content: item.content });
    }

    const sliced = valid.slice(-limit);
    dropLeadingAssistants(sliced);

    const charLimit = Math.max(0, Number(maxTotalChars) || 0);
    if (charLimit > 0) {
        const countChars = (arr) => arr.reduce((sum, m) => sum + [...m.content].length, 0);
        while (sliced.length > 0 && countChars(sliced) > charLimit) {
            sliced.shift();
            dropLeadingAssistants(sliced);
        }
    }
    return sliced;
}
