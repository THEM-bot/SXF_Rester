/**
 * `obsidian` 工具的执行逻辑。与 tool.js 分开，方便单测。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clientFromEnv, obsidianConfig } from "./client.js";
import { KB_DIRS, EXP_DIRS, buildNote, safeName, today, summarizeText } from "./kb.js";
import { syncWorkspace, workspaceNoteName } from "./sync.js";

// fileURLToPath 而不是 URL.pathname：后者不解码 %20，插件装在含空格/中文的目录下会拼错路径
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PMW = path.join(HERE, "..", "..", "tools", "pmw.mjs");

function kbReady() {
    const cfg = obsidianConfig();
    if (!cfg) {
        return { ok: false, error: "还没配 Obsidian 知识库：需要环境变量 OBSIDIAN_API_KEY（Obsidian → 设置 → Local REST API 的 Key）。" };
    }
    return { ok: true, cfg };
}

/** 找「当前工作区」：优先用传进来的 dir，其次问 pmw。 */
function resolveWorkspaceDir(dir) {
    if (dir) return dir;
    try {
        const txt = execFileSync(process.execPath, [PMW, "status", "--json"], {
            encoding: "utf8",
            env: process.env,
        });
        const j = JSON.parse(txt);
        return j?.result?.dir ?? null;
    } catch {
        return null;
    }
}

export async function runObsidianAction(args) {
    const action = args?.action;
    if (!action) return { ok: false, action: "?", error: "缺少 action" };

    // lesson 允许在知识库没连上时也记：先落工作区，连不上不算失败
    if (action === "lesson") return await runLesson(args);

    const ready = kbReady();
    if (!ready.ok) return { ok: false, action, error: ready.error };
    const client = clientFromEnv();

    if (action === "status") {
        let vault = null, err = "";
        try { vault = await client.listVault(); } catch (e) { err = e.message; }
        if (err) return { ok: false, action, error: `连不上 Obsidian：${err}（Obsidian 开着吗？Local REST API 插件启用了吗？）` };
        // listVault 只给顶层条目，需求要单独问 10-需求 这一层
        let reqDirs = [];
        try { reqDirs = await client.listDir(KB_DIRS.requirements); } catch { }
        const seg = (f) => String(f).replace(/\/+$/, "").split("/").pop();
        const reqs = reqDirs.map(seg).filter(Boolean);
        // 顺手验证「需求总览」读得到，确认读权限没问题
        let hubOk = false;
        try { await client.read(`${KB_DIRS.index}/需求总览.md`); hubOk = true; } catch { }
        // 本地还有几条被指正没沉淀 —— 这是最容易拖成「永远不记」的一类
        const dir = resolveWorkspaceDir(args.dir ?? "");
        const L = await import("../../tools/lib/lessons.mjs");
        const pending = dir ? L.pendingLessonCount(dir) : 0;
        let corrCount = 0;
        try { corrCount = (await client.listDir(KB_DIRS.corrections)).filter((f) => f.endsWith(".md")).length; } catch { }
        const lines = [
            `知识库已连接：${ready.cfg.protocol}://${ready.cfg.host}:${ready.cfg.port}`,
            `里面已有 ${reqs.length} 个需求${hubOk ? "，需求总览笔记正常" : ""}，${corrCount} 条被指正记录。`,
        ];
        if (pending) {
            lines.push("", `⚠ 本地还有 ${pending} 条被指正记录没沉淀（pmw note sync 或 pmw lesson to-kb）。`);
        }
        if (reqs.length) {
            lines.push("", "已同步的需求：");
            for (const r of reqs.slice(-12)) lines.push(`  · ${r}`);
        } else {
            lines.push("", "还没有需求同步进来。在工作区里说「同步到知识库」或用 pmw note sync。");
        }
        return { ok: true, action, text: lines.join("\n"), notes: reqs, pendingLessons: pending, corrections: corrCount };
    }

    if (action === "recall") {
        const q = args.query;
        if (!q) return { ok: false, action, error: "recall 需要 query" };
        // 先捞「被指正过」：这类笔记最能纠正当下判断，命中就该排在最前面。
        // 走全文检索而不是列目录，是因为用户问的往往是内容而不是标题。
        const hits = await client.search(q, 200);
        const isCorrection = (f) => String(f?.filename ?? "").startsWith(KB_DIRS.corrections);
        const corrHits = hits.filter(isCorrection);
        const otherHits = hits.filter((h) => !isCorrection(h));
        const ordered = [...corrHits, ...otherHits];
        const paths = ordered.map((h) => h.filename).slice(0, 15);
        if (!paths.length) {
            return { ok: true, action, text: `知识库里没找到「${q}」。这可能是第一次遇到，处理完记得用 remember 记一条。`, hits: [] };
        }
        const lines = [`「${q}」在知识库里找到 ${paths.length} 篇${corrHits.length ? `（其中 ${corrHits.length} 条是被指正记录，优先看）` : ""}：`];
        for (const h of ordered.slice(0, 8)) {
            lines.push("");
            lines.push(`### ${h.filename}${isCorrection(h) ? "  〔被指正过〕" : ""}`);
            for (const m of (h.matches ?? []).slice(0, 3)) {
                lines.push(`  …${String(m.context ?? "").replace(/\s+/g, " ").trim().slice(0, 220)}…`);
            }
        }
        lines.push("", "要看全文用 action=read + path。");
        return { ok: true, action, text: lines.join("\n"), hits: paths, corrections: corrHits.map((h) => h.filename) };
    }

    if (action === "read") {
        const p = args.path;
        if (!p) return { ok: false, action, error: "read 需要 path" };
        const body = await client.read(p);
        return { ok: true, action, path: p, text: body };
    }

    if (action === "tree") {
        const p = args.path || KB_DIRS.requirements;
        const files = await client.listDir(p);
        return { ok: true, action, path: p, text: `${p}：\n` + files.map((f) => `  ${f}`).join("\n"), notes: files };
    }

    if (action === "remember") {
        // 对外参数叫 noteTitle（叫 title 会让网关 524）；args.title 保留兼容老调用
        const title = args.noteTitle ?? args.title;
        const content = args.content;
        if (!title || !content) return { ok: false, action, error: "remember 需要 noteTitle 和 content" };
        const cat = EXP_DIRS[args.category] ?? EXP_DIRS.pitfall;
        const name = safeName(title);
        const notePath = `${cat}/${name}.md`;

        // 同一标题已存在 → 追加一节，而不是覆盖（经验会随次数变厚）
        let existing = null;
        try { existing = await client.read(notePath); } catch { }
        if (existing) {
            const entry = [`## ${today()} 又遇到一次`, "", content.trim(), ""].join("\n");
            await client.append(notePath, "\n" + entry);
            return { ok: true, action, path: notePath, text: `已追加到已有经验「${name}」（${notePath}）` };
        }

        const note = buildNote({
            title: name,
            type: "经验",
            tags: ["经验", ...(args.tags ?? [])],
            requirement: args.requirement || undefined,
            links: args.requirement ? [args.requirement] : [],
            status: "active",
            summary: summarizeText(content, { maxChars: 120 }).summary,
            extra: { category: cat.split("/").pop(), source: args.source || undefined },
            body: content.trim(),
        });
        await client.write(notePath, note);
        return { ok: true, action, path: notePath, text: `已记下「${name}」→ ${notePath}` };
    }

    if (action === "sync") {
        const dir = resolveWorkspaceDir(args.dir);
        if (!dir) return { ok: false, action, error: "找不到当前工作区，用 dir 指定" };
        let status;
        try {
            const txt = execFileSync(process.execPath, [PMW, "status", "--dir", dir, "--json"], { encoding: "utf8", env: process.env });
            status = JSON.parse(txt);
        } catch (e) {
            return { ok: false, action, error: `这个工作区还没初始化（先 pmw init --here）：${String(e.message).slice(0, 120)}` };
        }
        const state = { ...status.result, dir };
        const res = await syncWorkspace(dir, state, { includeDocx: Boolean(args.includeDocx) });
        if (!res.ok) return { ok: false, action, error: res.error };
        const lines = [`已同步「${res.name}」，${res.notes.length} 篇：`];
        for (const n of res.notes) lines.push(`  · ${n.kind} → ${n.path}`);
        if (res.skipped?.length) {
            lines.push("", "跳过：");
            for (const s of res.skipped) lines.push(`  · ${s}`);
        }
        return { ok: true, action, text: lines.join("\n"), notes: res.notes.map((n) => n.path) };
    }

    return { ok: false, action, error: `不认识的 action：${action}` };
}

/**
 * action=lesson：用户当面指正时，立刻记一条。
 *
 * 三条硬要求：
 *   1. **知识库没连上也要能记** —— 先写工作区 lessons.json。被指正是最容易忘的事，
 *      因为「连不上」而丢一条，下次必然重犯。
 *   2. **必须带正确做法** —— 只有「我错了」没有「下次怎么做」，等于没记。
 *   3. **顺手沉淀** —— 知识库连着就当场写进 60-被指正过/，别等用户想起来说「同步一下」。
 */
async function runLesson(args) {
    const L = await import("../../tools/lib/lessons.mjs");
    const dir = resolveWorkspaceDir(args.dir ?? "");
    if (!dir) {
        return {
            ok: false,
            action: "lesson",
            error: "找不到当前工作区：用 dir 指定（被指正记录存在需求工作区里，和 req.json 平级）。",
        };
    }

    const what = String(args.what ?? "").trim() || String(args.content ?? "").trim();
    const right = String(args.right ?? "").trim();
    if (!what) return { ok: false, action: "lesson", error: "还差 what：用户当时指出了什么（尽量用原话）。" };
    if (!right) {
        return {
            ok: false,
            action: "lesson",
            error: "还差 right：正确做法是什么。只记「我错了」没有信息量，下次还是会错。",
        };
    }

    let item;
    try {
        item = L.addLesson(dir, {
            what,
            right,
            wrongKind: args.wrongKind ?? "",
            check: args.check ?? "",
            title: args.noteTitle ?? args.title ?? "",
            source: "user",
        });
    } catch (e) {
        return { ok: false, action: "lesson", error: String(e?.message ?? e) };
    }

    const lines = [
        `已记住 ${item.id}（${item.wrongKind}）：`,
        `  · 发生了什么：${item.what}`,
        `  · 下次这么做：${item.right}`,
    ];
    if (!item.check) lines.push("  · 还差「怎么判断适用」：这条以后可能在别的场景被误用，建议补一句（pmw lesson edit " + item.id + " --check \"...\"）。");

    // 知识库连着就当场沉淀；连不上不算失败
    let sunk = null;
    try {
        const sync = await import("./sync.js");
        const name = workspaceNoteName({ title: res_name(dir) }, dir);
        sunk = await sync.syncLessons(dir, name);
    } catch {
        sunk = null;
    }
    if (sunk?.ok && sunk.written?.length) {
        lines.push(`  · 已写入知识库：${sunk.written.map((w) => w.path).join("、")}`);
    } else if (sunk && !sunk.ok) {
        lines.push(`  · 知识库没连上（${sunk.error}）：已存在工作区里，连上后 pmw note sync 会补进去。`);
    }

    return {
        ok: true,
        action: "lesson",
        text: lines.join("\n"),
        path: sunk?.written?.[0]?.path ?? null,
        lesson: item,
        pending: L.pendingLessonCount(dir),
    };
}

/** 工作区名：优先用 req.json/project.json 里的标题，取不到就用目录名。 */
function res_name(dir) {
    try {
        for (const f of ["req.json", "project.json"]) {
            const p = path.join(dir, f);
            if (fs.existsSync(p)) {
                const j = JSON.parse(fs.readFileSync(p, "utf8"));
                if (j?.title) return j.title;
            }
        }
    } catch {
        /* 用目录名 */
    }
    return dir.split(/[\\/]/).filter(Boolean).pop() || "未命名";
}
