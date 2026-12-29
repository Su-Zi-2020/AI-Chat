// 纯函数情绪解析器：从含表演提示的原始文本中提取标准情绪态与强度（零浏览器 API 依赖）

export const EMOTIONS = [
    'neutral',
    'happy',
    'shy',
    'sad',
    'angry',
    'surprised',
    'sleepy',
];

const CUE_PATTERN = /\[([^\]\n]{1,80})\]|<(whisper|emphasis)>/gi;

const EMOTION_RULES = [
    {
        emotion: 'happy',
        pattern: /笑|开心|高兴|乐|得意|调侃|俏皮|来劲|兴奋|欢快|明快|laughing|chuckling/i,
    },
    {
        emotion: 'shy',
        pattern: /害羞|不好意思|脸红|小声|悄悄|撒娇|温柔|柔声|轻声|温暖|whisper/i,
    },
    {
        emotion: 'sad',
        pattern: /失落|难过|委屈|叹气|遗憾|伤感|低落|无奈|怀念|sighing/i,
    },
    {
        emotion: 'angry',
        pattern: /嫌弃|嘴硬|生气|吐槽|不满|反驳|烦|炸毛|冷哼|阴阳|毒舌|恼/i,
    },
    {
        emotion: 'surprised',
        pattern: /惊讶|震惊|诧异|吓|突然|愣|gasping/i,
    },
    {
        emotion: 'sleepy',
        pattern: /懒洋洋|困|打哈欠|散漫|迷糊|慵懒|疲惫|慢吞吞|yawning/i,
    },
];

const HIGH_INTENSITY_PATTERN = /<emphasis>|大笑|兴奋|震惊|炸毛|突然来劲|laughing|gasping/i;
const LOW_INTENSITY_PATTERN = /<whisper>|带点|有点|轻微|小声/i;

function matchCueEmotion(cueText) {
    let bestEmotion = null;
    let bestIndex = Infinity;

    for (const rule of EMOTION_RULES) {
        const match = rule.pattern.exec(cueText);
        if (match && match.index < bestIndex) {
            bestIndex = match.index;
            bestEmotion = rule.emotion;
        }
    }

    return bestEmotion;
}

/**
 * 从包含表演提示的原始回复文本中解析标准情绪。
 * 必须接收 stripDeliveryCues() 之前的原始文本。
 *
 * @param {string} rawText
 * @returns {{ emotion: string, intensity: number, cues: string[] }}
 */
export function parseEmotion(rawText = '') {
    if (rawText == null) {
        return { emotion: 'neutral', intensity: 0, cues: [] };
    }

    const text = String(rawText);
    if (!text.trim()) {
        return { emotion: 'neutral', intensity: 0, cues: [] };
    }

    const cues = [];
    const bracketCues = [];
    let hasWhisperTag = false;

    CUE_PATTERN.lastIndex = 0;
    let match;
    while ((match = CUE_PATTERN.exec(text)) !== null) {
        cues.push(match[0]);
        if (match[1] !== undefined) {
            bracketCues.push(match[1]);
        } else if (match[2] && match[2].toLowerCase() === 'whisper') {
            hasWhisperTag = true;
        }
    }

    let emotion = 'neutral';

    for (const cueText of bracketCues) {
        const matched = matchCueEmotion(cueText);
        if (matched) {
            emotion = matched;
            break;
        }
    }

    if (emotion === 'neutral' && hasWhisperTag) {
        emotion = 'shy';
    }

    if (emotion === 'neutral') {
        return { emotion: 'neutral', intensity: 0, cues };
    }

    let intensity = 0.6;
    if (HIGH_INTENSITY_PATTERN.test(text)) {
        intensity = 0.9;
    } else if (LOW_INTENSITY_PATTERN.test(text)) {
        intensity = 0.45;
    }

    return { emotion, intensity, cues };
}
