// POST /api/chat & POST /api/chat/guest —— 把模型的流式输出转发给前端。
// 帧格式：{"type":"start"} / {"delta":"…"} / {"type":"done"} / {"type":"error","message":"…"}

import { Router } from 'express';
import { fail, CODE } from '../http/respond.js';
import messagesDAO from '../db/dao/messages.js';
import { buildContextWithMeta, buildGuestContextWithMeta, compactIfNeeded } from '../services/context.js';
import { extractMemoriesIfNeeded } from '../services/memory.js';
import { createRateLimit } from '../middleware/rate-limit.js';
import { streamModel, UpstreamError } from '../services/llm.js';
import { requireUser } from '../middleware/auth.js';
import { config, resolveModel } from '../config/index.js';
import { getSetting } from '../db/settings.js';

const router = Router();

const chatRateLimit = createRateLimit({
    name: 'chat-min',
    windowMs: 60_000,
    max: 20,
    message: '发消息太快啦，休息几秒再聊吧',
});

const guestChatMinuteLimit = createRateLimit({
    name: 'guest-chat-min',
    windowMs: 60_000,
    max: config.guest.chatMaxPerMin,
    keyByUser: false,
    message: '游客发消息太快啦，休息几秒再聊吧',
});

const guestChatDailyLimit = createRateLimit({
    name: 'guest-chat-day',
    windowMs: 24 * 60 * 60_000,
    max: config.guest.chatMaxPerDay,
    keyByUser: false,
    message: '今日游客体验额度已用完，登录 GitHub 可继续聊哦',
});

function getClientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
    return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * 严格校验游客传入的 history 数组（纯函数，便于单测）。
 * 严禁 role: 'system' 防提示词注入；限制条数、单条字数与总字数。
 */
export function validateGuestHistory(rawHistory, opts = {}) {
    const maxMessages = opts.maxMessages ?? config.guest.maxHistoryMessages;
    const maxMessageChars = opts.maxMessageChars ?? config.context.maxMessageChars;
    const maxTotalChars = opts.maxTotalChars ?? config.guest.maxHistoryTotalChars;

    if (rawHistory === undefined || rawHistory === null) {
        return { ok: true, history: [] };
    }
    if (!Array.isArray(rawHistory)) {
        return { ok: false, message: 'history 必须是数组' };
    }
    if (rawHistory.length > maxMessages) {
        return { ok: false, message: `history 条数超出上限（最多 ${maxMessages} 条）` };
    }

    const sanitized = [];
    let totalChars = 0;

    for (let i = 0; i < rawHistory.length; i++) {
        const item = rawHistory[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return { ok: false, message: `history[${i}] 必须是对象` };
        }
        if (item.role !== 'user' && item.role !== 'assistant') {
            return { ok: false, message: `history[${i}].role 仅允许 user 或 assistant` };
        }
        if (typeof item.content !== 'string') {
            return { ok: false, message: `history[${i}].content 必须是字符串` };
        }
        const content = item.content.trim();
        if (!content) {
            return { ok: false, message: `history[${i}].content 不能为空` };
        }
        const len = [...content].length;
        if (len > maxMessageChars) {
            return { ok: false, message: `history[${i}].content 过长（上限 ${maxMessageChars} 字）` };
        }
        totalChars += len;
        if (totalChars > maxTotalChars) {
            return { ok: false, message: `history 总字数超出上限（上限 ${maxTotalChars} 字）` };
        }
        sanitized.push({ role: item.role, content });
    }

    return { ok: true, history: sanitized };
}

/** 公共 SSE 流式输出逻辑（先拉第一帧再切 200 SSE + AbortController 断连止损 + 空回复拦截） */
async function streamChatResponse({ res, messages, model, retrievalMeta, emptyLogPrefix, onDone }) {
    // 客户端断开（关页面 / 取消）时中断上游请求，避免白烧 token
    const controller = new AbortController();
    res.on('close', () => {
        if (!res.writableEnded) controller.abort(); // 正常结束时 writableEnded 为 true
    });

    // 本轮 token 用量 + 结束原因（流结束时由 llm.js 回调填入），用于成本统计与诊断
    let usage = null;
    let finishReason = '';

    const stream = streamModel({
        messages,
        signal: controller.signal,
        model,
        onUsage: (u) => {
            usage = u;
        },
        onFinish: (r) => {
            finishReason = r;
        },
    });

    // 先拉第一帧再建连：这样上游失败时还能返回 JSON 信封
    let first;
    try {
        first = await stream.next();
    } catch (e) {
        if (e instanceof UpstreamError) {
            return fail(res, e.status, CODE.UPSTREAM, e.message);
        }
        return fail(res, 500, CODE.INTERNAL, '模型调用失败');
    }

    // 上游可用，切成 SSE
    res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no', // 让 nginx 不要缓冲，否则流式会变成一次性吐
    });

    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`); // 发一帧
    send({ type: 'start' });
    if (retrievalMeta.corpusCount || retrievalMeta.memoryCount) {
        send({ type: 'status', step: 'retrieving', ...retrievalMeta });
    }

    let reply = '';

    try {
        if (!first.done && first.value) {
            reply += first.value;
            send({ delta: first.value });
        }

        for await (const delta of stream) {
            reply += delta;
            send({ delta });
        }

        // 空回复：推理模型可能把 max_tokens 全花在思考上（实测 maxTokens=20 时正文为空）。
        // 这种情况绝不能写进历史，否则会留下一条空消息污染后续所有装配。
        if (!reply.trim()) {
            console.error(
                `${emptyLogPrefix} finish=${finishReason || '?'} ` +
                    `usage=${JSON.stringify(usage)}`,
            );
            send({ type: 'error', message: '这次没说出话来，再试一次？' });
            return; // finally 会 res.end()
        }

        send({ type: 'done' });
        onDone?.({ reply, usage, finishReason });
    } catch (e) {
        if (controller.signal.aborted) {
            // 客户端主动断开：不写历史，安静结束
        } else {
            send({ type: 'error', message: e.message ?? '生成中断' }); // 流已开始，只能用帧报错
        }
    } finally {
        res.end();
    }
}

router.post('/', requireUser, chatRateLimit, async (req, res) => { // 主流程：校验 → 建流 → 转发 → 落库
    const raw = req.body?.text;

    if (typeof raw !== 'string') {
        return fail(res, 400, CODE.BAD_PARAM, 'text 必须是字符串');
    }

    const text = raw.trim();
    if (!text) return fail(res, 400, CODE.BAD_PARAM, 'text 不能为空');
    if ([...text].length > config.context.maxMessageChars) {
        return fail(res, 400, CODE.BAD_PARAM, `text 过长（上限 ${config.context.maxMessageChars} 字）`);
    }

    // 模型优先级：请求里传的 > 控制台保存的设置 > 配置默认值
    const requestedModel = req.body?.model;
    const pickedModel = requestedModel
        ? resolveModel(requestedModel)
        : resolveModel(getSetting('chat_model') ?? config.model);
    if (requestedModel && !pickedModel) {
        return fail(res, 400, CODE.BAD_PARAM, '不支持的 model');
    }

    // 装配上下文：人设 + 摘要 + 历史原文 + 动态注入（时钟/状态/混合检索/长期记忆）+ 末尾硬规则
    const { messages: history, meta: retrievalMeta } = await buildContextWithMeta(req.user.id, text);
    const messages = [...history, { role: 'user', content: text }];

    await streamChatResponse({
        res,
        messages,
        model: pickedModel,
        retrievalMeta,
        emptyLogPrefix: `[chat] 空回复 user=${req.user.id}`,
        onDone: ({ reply, usage, finishReason }) => {
            try {
                messagesDAO.appendExchange(text, reply, req.user.id); // 只有完整答完才成对写历史
            } catch (e) {
                // done 帧已经发出去了，改不了响应；只能记日志，避免"用户以为存了其实没存"
                console.error('[chat] 写入历史失败:', e.message);
            }

            // 异步压缩与记忆抽取：不阻塞这次回复，失败也只记日志
            compactIfNeeded(req.user.id).catch((e) => console.error('[context] 压缩失败:', e.message));
            extractMemoriesIfNeeded(req.user.id, text, reply).catch((e) => console.error('[memory] 抽取失败:', e.message));

            // 一行结构化日志：谁、花了多少 token、命中了多少前缀缓存、回了多长、有没有被截断
            console.log(
                `[chat] user=${req.user.id} in=${usage?.prompt_tokens ?? '?'} ` +
                    `cache_hit=${usage?.prompt_cache_hit_tokens ?? 0} ` +
                    `out=${usage?.completion_tokens ?? '?'} chars=${reply.length} ` +
                    `finish=${finishReason || '?'}${finishReason === 'length' ? ' ⚠️被max_tokens截断' : ''}`,
            );
        },
    });
});

// 游客流式对话：无需登录、严格按 IP 限流、忽略客户端 model、零落库、不触发压缩与记忆抽取
router.post('/guest', guestChatMinuteLimit, guestChatDailyLimit, async (req, res) => {
    const raw = req.body?.text;

    if (typeof raw !== 'string') {
        return fail(res, 400, CODE.BAD_PARAM, 'text 必须是字符串');
    }

    const text = raw.trim();
    if (!text) return fail(res, 400, CODE.BAD_PARAM, 'text 不能为空');
    if ([...text].length > config.context.maxMessageChars) {
        return fail(res, 400, CODE.BAD_PARAM, `text 过长（上限 ${config.context.maxMessageChars} 字）`);
    }

    const checked = validateGuestHistory(req.body?.history);
    if (!checked.ok) {
        return fail(res, 400, CODE.BAD_PARAM, checked.message);
    }

    // 忽略客户端 model，防止匿名用户指定高价模型
    const pickedModel = resolveModel(getSetting('chat_model') ?? config.model);

    const { messages: contextMessages, meta: retrievalMeta } = await buildGuestContextWithMeta(checked.history, text);
    const messages = [...contextMessages, { role: 'user', content: text }];
    const ip = getClientIp(req);

    await streamChatResponse({
        res,
        messages,
        model: pickedModel,
        retrievalMeta,
        emptyLogPrefix: `[chat:guest] 空回复 ip=${ip}`,
        onDone: ({ reply, usage, finishReason }) => {
            console.log(
                `[chat:guest] ip=${ip} in=${usage?.prompt_tokens ?? '?'} ` +
                    `cache_hit=${usage?.prompt_cache_hit_tokens ?? 0} ` +
                    `out=${usage?.completion_tokens ?? '?'} chars=${reply.length} ` +
                    `finish=${finishReason || '?'}${finishReason === 'length' ? ' ⚠️被max_tokens截断' : ''}`,
            );
        },
    });
});

export default router;
