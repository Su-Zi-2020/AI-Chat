// POST /api/tts —— 把一段文字合成语音。返回音频二进制；失败返回 JSON 信封。

import { Router } from 'express';
import { fail, CODE } from '../http/respond.js';
import { requireUser } from '../middleware/auth.js';
import { createRateLimit } from '../middleware/rate-limit.js';
import { synthesize, TtsUnavailable } from '../services/tts.js';
import { config } from '../config/index.js';
import { getSetting } from '../db/settings.js';

const CONTENT_TYPES = { mp3: 'audio/mpeg', wav: 'audio/wav', opus: 'audio/ogg' };

const router = Router();

const ttsMinuteLimit = createRateLimit({
    name: 'tts-min',
    windowMs: 60_000,
    max: 15,
    message: '语音合成请求太频繁，请稍后再试',
});
const ttsDailyLimit = createRateLimit({
    name: 'tts-day',
    windowMs: 24 * 60 * 60_000,
    max: 200,
    message: '今日语音合成额度已用完，明天再来吧',
});

const guestTtsMinuteLimit = createRateLimit({
    name: 'guest-tts-min',
    windowMs: 60_000,
    max: config.guest.ttsMaxPerMin,
    keyByUser: false,
    message: '游客语音合成请求太频繁，请稍后再试',
});
const guestTtsDailyLimit = createRateLimit({
    name: 'guest-tts-day',
    windowMs: 24 * 60 * 60_000,
    max: config.guest.ttsMaxPerDay,
    keyByUser: false,
    message: '今日游客语音额度已用完，登录 GitHub 可继续使用',
});

function requireGuestTtsEnabled(_req, res, next) {
    if (!config.guest.ttsEnabled) {
        return fail(res, 403, CODE.FORBIDDEN, '游客模式暂未开放语音合成，请登录后使用');
    }
    next();
}

router.post('/', requireUser, ttsMinuteLimit, ttsDailyLimit, async (req, res) => {
    const text = req.body?.text;
    if (typeof text !== 'string' || !text.trim()) {
        return fail(res, 400, CODE.BAD_PARAM, 'text 不能为空');
    }
    if ([...text].length > 500) {
        return fail(res, 400, CODE.BAD_PARAM, 'text 过长（上限 500 字，按句切分后调用）');
    }

    // 模型优先级：请求里传的 > 控制台保存的设置 > 配置默认值
    const allowed = new Set(config.tts.models.map((m) => m.id));
    const model = req.body?.model || getSetting('tts_model') || undefined;
    if (model && !allowed.has(model)) {
        return fail(res, 400, CODE.BAD_PARAM, '不支持的语音模型');
    }

    // 音色（reference_id）同优先级
    const voiceAllowed = new Set(config.tts.voices.map((v) => v.id));
    const voice = req.body?.voice || getSetting('tts_voice') || undefined;
    if (voice && !voiceAllowed.has(voice)) {
        return fail(res, 400, CODE.BAD_PARAM, '不支持的音色');
    }

    try {
        const buf = await synthesize(text, { model, voice });
        res.writeHead(200, {
            'content-type': CONTENT_TYPES[config.tts.format] ?? 'audio/mpeg',
            'content-length': buf.length,
            'cache-control': 'private, max-age=86400',
        });
        res.end(buf);
    } catch (e) {
        if (e instanceof TtsUnavailable) return fail(res, 503, CODE.UPSTREAM, e.message);
        console.error('[tts] 合成失败:', e.message);
        fail(res, 500, CODE.INTERNAL, '语音合成失败');
    }
});

// 游客语音合成：无需登录、受开关与按 IP 限流控制、忽略客户端 model/voice、复用 synthesize 缓存
router.post('/guest', requireGuestTtsEnabled, guestTtsMinuteLimit, guestTtsDailyLimit, async (req, res) => {
    const text = req.body?.text;
    if (typeof text !== 'string' || !text.trim()) {
        return fail(res, 400, CODE.BAD_PARAM, 'text 不能为空');
    }
    if ([...text].length > 500) {
        return fail(res, 400, CODE.BAD_PARAM, 'text 过长（上限 500 字，按句切分后调用）');
    }

    // 忽略客户端 model / voice，固定使用服务端配置
    const model = getSetting('tts_model') || undefined;
    const voice = getSetting('tts_voice') || undefined;

    try {
        const buf = await synthesize(text, { model, voice });
        res.writeHead(200, {
            'content-type': CONTENT_TYPES[config.tts.format] ?? 'audio/mpeg',
            'content-length': buf.length,
            'cache-control': 'private, max-age=86400',
        });
        res.end(buf);
    } catch (e) {
        if (e instanceof TtsUnavailable) return fail(res, 503, CODE.UPSTREAM, e.message);
        console.error('[tts:guest] 合成失败:', e.message);
        fail(res, 500, CODE.INTERNAL, '语音合成失败');
    }
});

export default router;
