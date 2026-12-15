// 角色卡：server/person/ 目录（结构照 LAPLACE Eidolon）。
//
//   persona.yaml   identity.*（name / shortName / fans / summary / viewerLine /
//                  localViewerLine / timezone）+ knowledge.*（facts / gate，暂未用到）
//   prompt.md      人设正文（系统提示词）
//   avatar.png     头像（自动找 avatar.{png,jpg,jpeg,webp}，通过 /api/persona/avatar 提供）
//   glossary.toml  STT 词表（还没接语音识别，占位）
//   references/    自拍参考图（还没接自拍，占位）
//   index/         检索索引（还没接检索，占位）
//
// 文件就是唯一来源，改完保存即生效（按 mtime/大小 判断是否变化），不用重启、不用 seed。
// 解析器仍支持 `## 示例` / `## 末尾复述` 两个保留分段（当前 prompt.md 是 Eidolon 原文，没有它们）。

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { estimateTokens } from './tokens.js';

const DEFAULT_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../person');
const AVATAR_EXTS = ['png', 'jpg', 'jpeg', 'webp'];
const IDENTITY_KEYS = ['name', 'shortName', 'fans', 'summary', 'viewerLine', 'localViewerLine', 'timezone'];

function personDir() {
    const raw = process.env.PERSONA_DIR;
    if (!raw) return DEFAULT_DIR;
    return isAbsolute(raw) ? raw : resolve(raw);
}

let cache = null; // { stamp, persona }

/* ────────── persona.yaml ────────── */

function unquote(v) {
    const s = v.trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
    return s;
}

/** 很小的 YAML 解析器：够读 persona.yaml（一层嵌套 + 折叠/字面块标量）。 */
function parseYaml(raw) {
    const lines = raw.split('\n');
    const out = {};
    let section = null;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const indent = line.match(/^\s*/)[0].length;
        const m = /^([\w-]+):\s*(.*)$/.exec(trimmed);
        if (!m) continue;

        let value = m[2];

        // 块标量（>-、| 等）：把后面缩进更深的行收进来
        if (/^[>|][-+]?\s*$/.test(value)) {
            const baseIndent = indent;
            const folded = value.startsWith('>');
            const block = [];
            let j = i + 1;
            for (; j < lines.length; j++) {
                const l = lines[j];
                if (l.trim() === '') {
                    block.push('');
                    continue;
                }
                if (l.match(/^\s*/)[0].length <= baseIndent) break;
                block.push(l.trim());
            }
            value = (folded ? block.join(' ') : block.join('\n')).trim();
            i = j - 1;
        } else {
            value = unquote(value);
        }

        if (indent === 0) {
            if (m[2].trim() === '') {
                section = out[m[1]] = {};
            } else {
                out[m[1]] = value;
                section = null;
            }
        } else if (section) {
            section[m[1]] = value;
        }
    }

    return out;
}

function identityLines(identity) {
    const lines = ['identity:'];
    for (const key of IDENTITY_KEYS) {
        const v = identity[key];
        if (v !== undefined && v !== '') lines.push(`  ${key}: ${String(v).replace(/\s*\n\s*/g, ' ')}`);
    }
    if (identity.avatar) lines.push(`  avatar: ${identity.avatar}`);
    return lines;
}

/** 只替换 identity: 那一块，其余（knowledge / 注释）原样保留。 */
function replaceIdentitySection(raw, lines) {
    const all = raw.split('\n');
    const start = all.findIndex((l) => /^identity:\s*$/.test(l));
    if (start === -1) return `${lines.join('\n')}\n${raw ? '\n' + raw : ''}`;

    let end = start + 1;
    while (end < all.length) {
        const l = all[end];
        if (l.trim() !== '' && !l.startsWith(' ') && !l.startsWith('\t')) break;
        end++;
    }
    return [...all.slice(0, start), ...lines, ...all.slice(end)].join('\n');
}

function findAvatar(dir) {
    for (const ext of AVATAR_EXTS) {
        const file = join(dir, `avatar.${ext}`);
        if (existsSync(file)) return file;
    }
    return null;
}

/* ────────── prompt.md ────────── */

function findHeading(text, title) {
    const re = new RegExp(`^##\\s*${title}\\s*$`, 'm');
    const m = re.exec(text);
    return m ? m.index : -1;
}

function parseExamples(block) {
    const pairs = [];
    let cur = null;
    const flush = () => {
        if (cur && cur.user.trim() && cur.assistant.trim()) {
            pairs.push([cur.user.trim(), cur.assistant.trim()]);
        }
        cur = null;
    };
    for (const rawLine of block.split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('## ')) {
            flush();
            continue;
        }
        if (!line.startsWith('用户') && !line.startsWith('你') && !cur) continue;

        const u = /^用户\s*[:：]\s*(.*)$/.exec(line);
        if (u) {
            flush();
            cur = { user: u[1], assistant: '' };
            continue;
        }
        const a = /^你\s*[:：]\s*(.*)$/.exec(line);
        if (a) {
            if (!cur) cur = { user: '', assistant: '' };
            cur.assistant += (cur.assistant ? '\n' : '') + a[1];
            continue;
        }
        if (cur) {
            if (cur.assistant) cur.assistant += '\n' + line;
            else cur.user += line;
        }
    }
    flush();
    return pairs;
}

function parsePromptMarkdown(raw) {
    const text = raw.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '').replace(/^\n+/, '');
    const exIdx = findHeading(text, '示例');
    const tailIdx = findHeading(text, '末尾复述');
    const cuts = [exIdx, tailIdx].filter((i) => i >= 0).sort((a, b) => a - b);

    const prompt = text.slice(0, cuts.length ? cuts[0] : text.length).trim();

    let examples = [];
    if (exIdx >= 0) {
        const next = cuts.find((i) => i > exIdx) ?? text.length;
        examples = parseExamples(text.slice(exIdx, next));
    }

    let tailPrompt = '';
    if (tailIdx >= 0) {
        tailPrompt = text
            .slice(tailIdx)
            .replace(/^##\s*末尾复述\s*\n?/, '')
            .trim();
    }

    return { prompt, examples, tailPrompt };
}

function serializePromptMarkdown({ prompt, examples, tailPrompt }) {
    const lines = [String(prompt).trim(), ''];
    if (examples?.length) {
        lines.push('## 示例', '');
        for (const [user, assistant] of examples) {
            lines.push(`用户：${user}`, `你：${assistant}`, '');
        }
    }
    if (tailPrompt && tailPrompt.trim()) {
        lines.push('## 末尾复述', '', tailPrompt.trim(), '');
    }
    return lines.join('\n');
}

/* ────────── 对外 ────────── */

/** 头像文件路径（没有就 null）。路由用它提供 /api/persona/avatar。 */
export function personAvatarFile() {
    return findAvatar(personDir());
}

/**
 * 读角色卡。文件没变返回缓存；变了（mtime/大小不同）就重新解析。
 * 改 persona.yaml 或 prompt.md 保存后，下一次请求自动生效。
 */
export function getPersona() {
    const dir = personDir();
    const yamlFile = join(dir, 'persona.yaml');
    const promptFile = join(dir, 'prompt.md');
    if (!existsSync(promptFile)) throw new Error(`人设文件不存在：${promptFile}`);

    const parts = [yamlFile, promptFile].map((f) => {
        if (!existsSync(f)) return 'missing';
        const s = statSync(f);
        return `${f}:${s.mtimeMs}:${s.size}`;
    });
    const avatar = findAvatar(dir);
    const avatarStamp = avatar ? `${avatar}:${statSync(avatar).mtimeMs}` : 'no-avatar';
    const stamp = [...parts, avatarStamp].join('|');

    if (cache && cache.stamp === stamp) return cache.persona;

    const meta = existsSync(yamlFile) ? parseYaml(readFileSync(yamlFile, 'utf8')) : {};
    const identity = meta.identity ?? {};
    const { prompt, examples, tailPrompt } = parsePromptMarkdown(readFileSync(promptFile, 'utf8'));

    const persona = {
        name: identity.name || '明前奶绿',
        avatar: avatar ? '/api/persona/avatar' : identity.avatar || '',
        prompt,
        examples,
        tailPrompt,
        identity: {
            name: identity.name || '明前奶绿',
            shortName: identity.shortName || '',
            fans: identity.fans || '',
            summary: identity.summary || '',
            viewerLine: identity.viewerLine || '',
            localViewerLine: identity.localViewerLine || '',
            timezone: identity.timezone || 'Asia/Shanghai',
        },
    };

    cache = { stamp, persona };

    console.log(
        `[persona] 已加载「${persona.name}」：人设 ${estimateTokens(persona.prompt)} token · ` +
            `${persona.examples.length} 条示例 · 末尾复述 ${estimateTokens(persona.tailPrompt)} token`,
    );
    return persona;
}

/** 写回角色卡文件（/api/persona/save 用）。头像文件不在这里管。 */
export function savePersona({ name, avatar, prompt, examples, tailPrompt }) {
    const dir = personDir();
    const yamlFile = join(dir, 'persona.yaml');
    const rawYaml = existsSync(yamlFile) ? readFileSync(yamlFile, 'utf8') : '';

    let identity = {};
    try {
        identity = parseYaml(rawYaml).identity ?? {};
    } catch {
        // 没有 yaml 就从空开始
    }

    let changed = false;
    if (name && name !== identity.name) {
        identity.name = name;
        changed = true;
    }
    // 文件头像优先；不把派生出来的 URL 写进 yaml
    if (avatar !== undefined && avatar !== '/api/persona/avatar' && avatar !== (identity.avatar ?? '')) {
        identity.avatar = avatar;
        changed = true;
    }
    if (changed) writeFileSync(yamlFile, replaceIdentitySection(rawYaml, identityLines(identity)), 'utf8');

    writeFileSync(join(dir, 'prompt.md'), serializePromptMarkdown({ prompt, examples, tailPrompt }), 'utf8');

    cache = null;
    return getPersona();
}

/* ────────── 每轮前缀（照 Eidolon 的 buildPersonaPrefix）────────── */

function formatClock(now, timeZone) {
    const fmt = new Intl.DateTimeFormat('zh-CN', {
        timeZone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    });
    const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
    return `${p.year}年${p.month}月${p.day}日 ${p.weekday} ${p.hour}:${p.minute}`;
}

/**
 * 每轮 system 前缀：时钟 +（登录用户时的）观众行。
 * 对应 Eidolon 的「现在是 …」「今天来花店的奶糖花叫「xxx」」。
 * 时间/日期必须给 —— 没有它「今天」「昨天」全都无法解析。
 */
export function buildPersonaPrefix({ viewerName = '', now = new Date() } = {}) {
    const p = getPersona();
    const tz = p.identity.timezone || 'Asia/Shanghai';
    const lines = [];

    try {
        lines.push(
            `现在是 ${formatClock(now, tz)}。如果用户问到时间或日期，根据这里的事实回答；不要主动念时间，除非话题相关。`,
        );
    } catch {
        // 时区写错时不要炸掉整个对话
    }

    const raw = p.identity.localViewerLine || p.identity.viewerLine || '';
    if (viewerName && raw) {
        const line = raw
            .replaceAll('{fans}', p.identity.fans || '观众')
            .replaceAll('{viewer}', viewerName)
            .replaceAll('{uid}', '');
        if (line.trim()) {
            lines.push(line + '聊天里可以自然地叫她/他的名字，但不要每句都重复，也不要主动念UID。');
        }
    }

    return lines.join('\n');
}

/**
 * 渲染成给模型的两段 system：
 *   head —— 人设 + 示例，放在最前
 *   tail —— 行为复述，放在历史之后（防稀释）
 */
export function personaMessages() {
    const p = getPersona();

    const parts = [p.prompt.trim()];
    if (p.examples.length) {
        parts.push('示例：');
        for (const [user, assistant] of p.examples) {
            parts.push(`用户：${user}\n你：${assistant}`);
        }
    }

    return {
        head: { role: 'system', content: parts.join('\n\n') },
        tail: p.tailPrompt.trim() ? { role: 'system', content: p.tailPrompt.trim() } : null,
    };
}
