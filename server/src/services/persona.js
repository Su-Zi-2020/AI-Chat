// 角色卡：单文件 markdown（server/persona.md），文件就是唯一来源。
//
// 为什么不放数据库：人设经常改，一改就要 seed / 重启；放成 md 可以直接编辑，
// 保存后下次读取自动生效（按 mtime 判断有没有变），也能进 git、能 diff。
//
// 文件格式（见 server/persona.md）：
//   ---
//   name: 明前奶绿
//   avatar: /avatar.jpg
//   ---
//   <人设正文，里面可以有自己的 # 标题>
//   ## 示例
//   用户：...
//   你：...
//   ## 末尾复述
//   <硬规则>
//
// 只有两个分段标题是保留的：`## 示例` 和 `## 末尾复述`。

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { estimateTokens } from './tokens.js';

const DEFAULT_FILE = join(dirname(fileURLToPath(import.meta.url)), '../../persona.md');

function personaFile() {
    const raw = process.env.PERSONA_FILE;
    if (!raw) return DEFAULT_FILE;
    return isAbsolute(raw) ? raw : resolve(raw);
}

let cache = null; // { stamp, persona }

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
        if (!line.startsWith('用户') && !line.startsWith('你') && !cur) continue; // 分段前的杂行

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
        // 续行（示例里允许折行）
        if (cur) {
            if (cur.assistant) cur.assistant += '\n' + line;
            else cur.user += line;
        }
    }
    flush();
    return pairs;
}

function parsePersona(raw) {
    let text = raw.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
    const meta = { name: '明前奶绿', avatar: '' };

    if (text.startsWith('---\n')) {
        const end = text.indexOf('\n---\n', 4);
        if (end !== -1) {
            const fm = text.slice(4, end);
            text = text.slice(end + 5);
            for (const line of fm.split('\n')) {
                const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line.trim());
                if (!m) continue;
                if (m[1] === 'name') meta.name = m[2].trim() || meta.name;
                if (m[1] === 'avatar') meta.avatar = m[2].trim();
            }
        }
    }

    text = text.replace(/^\n+/, '');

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

    return { name: meta.name, avatar: meta.avatar, prompt, examples, tailPrompt };
}

function serializePersona({ name, avatar, prompt, examples, tailPrompt }) {
    const lines = ['---', `name: ${name}`, `avatar: ${avatar ?? ''}`, '---', '', String(prompt).trim(), ''];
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

/** 读人设文件。文件没变就返回缓存；变了（mtime/大小不同）就重新解析。 */
export function getPersona() {
    const file = personaFile();
    if (!existsSync(file)) throw new Error(`人设文件不存在：${file}`);

    const stat = statSync(file);
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    if (cache && cache.stamp === stamp) return cache.persona;

    const persona = parsePersona(readFileSync(file, 'utf8'));
    cache = { stamp, persona };

    console.log(
        `[persona] 已加载「${persona.name}」：人设 ${estimateTokens(persona.prompt)} token · ` +
            `${persona.examples.length} 条示例 · 末尾复述 ${estimateTokens(persona.tailPrompt)} token`,
    );
    return persona;
}

/** 写回人设文件（/api/persona/save 用）。写完清缓存，下次读取重新解析。 */
export function savePersona({ name, avatar, prompt, examples, tailPrompt }) {
    writeFileSync(personaFile(), serializePersona({ name, avatar, prompt, examples, tailPrompt }), 'utf8');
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
