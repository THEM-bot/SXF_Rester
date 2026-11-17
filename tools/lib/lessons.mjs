/**
 * 「被指正记录」——用户当面纠正 AI 的那一下，先落到工作区，再沉淀进知识库。
 *
 * 为什么要有这一层，而不是让模型直接写 Obsidian：
 *   1. 知识库可能没连上（没开 Obsidian / 没配 key）。被指正是最容易忘的事，
 *      一旦因为「连不上」而没记，下次必然重犯 —— 所以先写本地，绝不丢。
 *   2. 指正往往发生在对话里、带着情绪和上下文。先记原始四段、留个 pending，
 *      事后再由 sync 提炼成知识库笔记，比让模型一边道歉一边总结靠谱。
 *   3. 用户能看到「我被记下来了」这件事，才会相信这套东西真的在学。
 *
 * 存成 lessons.json，和 req.json / project.json 平级（一个需求一份）。
 * 内容敏感度不高，但仍是用户自己的目录，不写进插件仓库。
 */
import fs from 'node:fs';
import path from 'node:path';

export const LESSON_KINDS = ['事实错', '判断错', '越界了', '偏好'];

/** 一条记录必须回答的四个问题；缺哪个就提示哪个。 */
export const LESSON_FIELDS = [
    { key: 'what', label: '当时发生了什么', required: true },
    { key: 'wrongKind', label: '错在哪（事实错 / 判断错 / 越界了 / 偏好）', required: true },
    { key: 'right', label: '正确做法', required: true },
    { key: 'check', label: '怎么判断适用', required: false },
];

export function lessonsFile(dir) {
    return path.join(dir, 'lessons.json');
}

export function loadLessons(dir) {
    const f = lessonsFile(dir);
    try {
        const raw = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
        const j = JSON.parse(raw);
        if (j && Array.isArray(j.items)) return j;
    } catch {
        /* 没有就当成空 */
    }
    return { schema: 1, items: [] };
}

function saveLessons(dir, doc) {
    const f = lessonsFile(dir);
    doc.schema = 1;
    doc.updatedAt = new Date().toISOString();
    const body = `${JSON.stringify(doc, null, 2)}\n`;
    const tmp = `${f}.tmp-${process.pid}-${Date.now().toString(36)}`;
    try {
        fs.writeFileSync(tmp, body, 'utf8');
        fs.renameSync(tmp, f);
    } catch (e) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        fs.writeFileSync(f, body, 'utf8');
    }
    return doc;
}

function nextLessonId(doc) {
    let max = 0;
    for (const it of doc.items) {
        const m = /^L(\d+)$/.exec(String(it.id ?? ''));
        if (m) max = Math.max(max, Number(m[1]));
    }
    return `L${String(max + 1).padStart(3, '0')}`;
}

/**
 * 记一条被指正。
 * @param {string} dir 工作区
 * @param {{what:string, wrongKind?:string, right:string, check?:string, scope?:string,
 *          source?:string, stage?:string, title?:string, by?:string}} o
 */
export function addLesson(dir, o) {
    const what = String(o?.what ?? '').trim();
    const right = String(o?.right ?? '').trim();
    if (!what) throw new Error('要写清「当时发生了什么」：用户指出了你哪一步做错了');
    if (!right) throw new Error('要写清「正确做法」：不写下一次照做的动作，这条记录等于没记');
    const wrongKindRaw = String(o?.wrongKind ?? '').trim();
    const wrongKind = LESSON_KINDS.includes(wrongKindRaw) ? wrongKindRaw : (wrongKindRaw || '判断错');

    const doc = loadLessons(dir);
    const item = {
        id: nextLessonId(doc),
        at: new Date().toISOString(),
        stage: o?.stage ? String(o.stage) : null,
        what,
        wrongKind,
        right,
        check: String(o?.check ?? '').trim(),
        scope: String(o?.scope ?? '').trim(),
        // 标题就是结论：不给就让调用方补，反正知识库里靠这个当文件名
        title: String(o?.title ?? '').trim(),
        source: String(o?.source ?? 'user').trim() || 'user',
        by: String(o?.by ?? '').trim() || null,
        // pending → 还没沉淀进知识库；synced 之后就带 note 路径
        status: 'pending',
        note: null,
        syncedAt: null,
    };
    doc.items.push(item);
    saveLessons(dir, doc);
    return item;
}

export function listLessons(dir, { status, all = false, limit = 0 } = {}) {
    const doc = loadLessons(dir);
    let items = doc.items.slice();
    if (status) items = items.filter((x) => x.status === status);
    else if (!all) items = items.filter((x) => x.status === 'pending');
    items.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    if (limit > 0) items = items.slice(-limit);
    return items;
}

export function markSynced(dir, ids, notePath) {
    const doc = loadLessons(dir);
    const set = new Set(ids.map(String));
    let n = 0;
    for (const it of doc.items) {
        if (!set.has(String(it.id))) continue;
        it.status = 'synced';
        it.note = notePath;
        it.syncedAt = new Date().toISOString();
        n += 1;
    }
    if (n) saveLessons(dir, doc);
    return n;
}

/** 删掉一条（记错了、或者本就不该记）。返回是否删到。 */
export function dropLesson(dir, id) {
    const doc = loadLessons(dir);
    const before = doc.items.length;
    doc.items = doc.items.filter((x) => String(x.id) !== String(id));
    if (doc.items.length === before) return false;
    saveLessons(dir, doc);
    return true;
}

/** 补写某条记录缺的字段（常见的是事后补「怎么判断适用」）。 */
export function patchLesson(dir, id, patch) {
    const doc = loadLessons(dir);
    const it = doc.items.find((x) => String(x.id) === String(id));
    if (!it) return null;
    for (const k of ['what', 'right', 'check', 'scope', 'title', 'wrongKind']) {
        if (patch[k] !== undefined && String(patch[k]).trim() !== '') it[k] = String(patch[k]).trim();
    }
    it.updatedAt = new Date().toISOString();
    saveLessons(dir, doc);
    return it;
}

/** 未沉淀的条数——给 status / 巡检 / 面板用。 */
export function pendingLessonCount(dir) {
    return loadLessons(dir).items.filter((x) => x.status === 'pending').length;
}

/* ---------------- 渲染：知识库笔记正文的唯一来源 ---------------- */

/**
 * 一条记录 → 笔记正文（固定四段 + 出处）。
 *
 * 格式只在这里定义一次：以后要加一段（比如「用户原话」），改这里，
 * CLI 的 `pmw note sync`、`lesson to-kb`、面板预览会一起变。
 */
export function renderLessonEntry(it, requirement) {
    const lines = [];
    lines.push(`## 当时发生了什么`, '', String(it.what || '').trim() || '（未填）', '');
    lines.push(`## 我错在哪`, '', `${it.wrongKind || '判断错'}`, '');
    lines.push(`## 正确做法`, '', String(it.right || '').trim() || '（未填）', '');
    lines.push(
        `## 怎么判断适用`,
        '',
        String(it.check || '').trim() || '（还没写：什么情况下这条成立、什么情况下不成立）',
        '',
    );
    if (it.scope) lines.push(`## 适用范围`, '', String(it.scope).trim(), '');
    const src = [];
    if (requirement) src.push(`需求：${requirement}`);
    if (it.stage) src.push(`阶段：${it.stage}`);
    if (it.at) src.push(`时间：${String(it.at).slice(0, 16).replace('T', ' ')}`);
    src.push(`来源：${it.source === 'user' ? '用户当面指正' : it.source}`);
    lines.push(`## 出处`, '', src.join(' · '), '');
    return lines.join('\n').trim();
}

/** 一句话摘要：给 Dataview 表格和检索用。 */
export function summaryOf(it) {
    const kind = it.wrongKind || '判断错';
    const right = String(it.right || '').replace(/\s+/g, ' ').trim();
    return `${kind}：${right.slice(0, 80)}${right.length > 80 ? '…' : ''}`;
}

/**
 * 提炼给模型看的提示块（回喂用）。
 * 故意只给「错在哪 + 正确做法」，不给整段四段式——回喂要省上下文，
 * 让模型知道避开什么就够了；要细节它会去 read 原文。
 */
export function promptBlock(items, { limit = 5 } = {}) {
    const list = (items || []).slice(-limit);
    if (!list.length) return '';
    const lines = ['## 以前在这些地方被指正过（先照着改，别再犯）'];
    for (const it of list) {
        const check = it.check ? `（适用：${String(it.check).slice(0, 40)}）` : '';
        lines.push(`- ${it.wrongKind || '判断错'}：${String(it.what).slice(0, 60)} → ${String(it.right).slice(0, 90)}${check}`);
    }
    return lines.join('\n');
}
