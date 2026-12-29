// 轻量滑动窗口限流中间件（零外部依赖）：按 IP + userId 双维度限流。
// 防止公网部署后被脚本刷爆 DeepSeek / Fish Audio 计费额度。

import { fail, CODE } from '../http/respond.js';

function getClientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) {
        return fwd.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * 创建滑动窗口限流中间件。
 * @param {object} opts
 * @param {string} opts.name        限流器名称（用于分桶 key）
 * @param {number} opts.windowMs    时间窗口（毫秒）
 * @param {number} opts.max         窗口内允许的最大请求数
 * @param {string} [opts.message]   超限提示语
 * @param {boolean} [opts.keyByUser=true] 是否同时按 userId 分桶；false 时仅按 IP 分桶
 */
export function createRateLimit({ name, windowMs, max, message, keyByUser = true }) {
    const buckets = new Map(); // key -> number[] (timestamps)

    // 定期清理过期桶，防止长期运行内存泄漏；unref 不阻塞进程退出
    const timer = setInterval(() => {
        const cutoff = Date.now() - windowMs;
        for (const [k, stamps] of buckets.entries()) {
            const kept = stamps.filter((t) => t > cutoff);
            if (kept.length) buckets.set(k, kept);
            else buckets.delete(k);
        }
    }, Math.max(windowMs, 60_000));
    timer.unref?.();

    return (req, res, next) => {
        const now = Date.now();
        const cutoff = now - windowMs;
        const ip = getClientIp(req);
        const keys = [`${name}:ip:${ip}`];
        if (keyByUser && req.user?.id) keys.push(`${name}:uid:${req.user.id}`);

        for (const key of keys) {
            const prev = (buckets.get(key) ?? []).filter((t) => t > cutoff);
            if (prev.length >= max) {
                const retryAfter = Math.max(1, Math.ceil((prev[0] + windowMs - now) / 1000));
                res.setHeader('Retry-After', String(retryAfter));
                res.setHeader('X-RateLimit-Limit', String(max));
                res.setHeader('X-RateLimit-Remaining', '0');
                return fail(res, 429, CODE.TOO_MANY_REQUESTS, message ?? `请求过于频繁，请 ${retryAfter} 秒后再试`);
            }
            prev.push(now);
            buckets.set(key, prev);
        }

        const remaining = Math.max(0, max - Math.max(...keys.map((k) => buckets.get(k)?.length ?? 0)));
        res.setHeader('X-RateLimit-Limit', String(max));
        res.setHeader('X-RateLimit-Remaining', String(remaining));
        next();
    };
}
