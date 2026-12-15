// 角色卡：server/person/ 目录（结构照 LAPLACE Eidolon）。
//
//   persona.yaml   identity.name（shortName / fans / timezone 先留着，暂未用到）
//   prompt.md      人设正文 + `## 示例` + `## 末尾复述`
//   avatar.png     头像（自动找 avatar.{png,jpg,jpeg,webp}，通过 /api/persona/avatar 提供）
//
// 文件就是唯一来源，改完保存即生效（按 mtime/大小 判断是否变化），不用重启、不用 seed。
// 只有两个分段标题是保留的：`## 示例` 和 `## 末尾复述`。

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { estimateTokens } from './tokens.js';

const DEFAULT_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../person');
const AVATAR_EXTS = ['png', 'jpg', 'jpeg', 'webp'];

function personDir() {
    const raw = process.env.PERSONA_DIR;
    if (!raw) return DEFAULT_DIR;
    return isAbsolute(raw) ? raw : resolve(raw);
}

let cache = null; // { stamp, persona }

/* ────────── persona.yaml（只解析一层嵌套，够用）────────── */

function unquote(v) {
    const s = v.trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
    return s;
}

function parseYaml(raw) {
    const out = {};
    let section = null;
    for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const indent = line.match(/^\s*/)[0].length;
        const m = /^([\w-]+):\s*(.*)$/.exec(trimmed);
        if (!m) continue;
        if (indent === 0) {
            if (!m[2]) {
                section = out[m[1]] = {};
            } else {
                out[m[1]] = unquote(m[2]);
                section = null;
            }
        } else if (section) {
            section[m[1]] = unquote(m[2]);
        }
    }
    return out;
}

function serializeYaml(identity) {
    const lines = ['# 明前奶绿 的人设设置（字段命名照 LAPLACE Eidolon）', 'identity:'];
    for (const key of ['name', 'shortName', 'fans', 'timezone']) {
        if (identity[key] !== undefined && identity[key] !== '') lines.push(`  ${key}: ${identity[key]}`);
    }
    if (identity.avatar) lines.push(`  avatar: ${identity.avatar}`);
    return lines.join('\n') + '\n';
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
    let identity = {};
    try {
        identity = parseYaml(readFileSync(yamlFile, 'utf8')).identity ?? {};
    } catch {
        // 没有 yaml 就从空开始
    }
    if (name) identity.name = name;
    // 文件头像会优先于 identity.avatar；这里不把派生出来的 URL 写进 yaml
    if (avatar !== undefined && avatar !== '/api/persona/avatar') identity.avatar = avatar;

    writeFileSync(yamlFile, serializeYaml(identity), 'utf8');
    writeFileSync(join(dir, 'prompt.md'), serializePromptMarkdown({ prompt, examples, tailPrompt }), 'utf8');

    cache = null;
    return getPersona();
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
