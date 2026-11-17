// 把面板渲染成一张静态 HTML，用来目视检查（不依赖浏览器的壳子）。
// 用法：node tools/preview-panel.mjs [工作区路径]
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, "..");
const CLIENT = path.join(PKG, "lib", "client.js");
const OUT_DIR = path.join(PKG, ".preview");

/**
 * 默认工作区：不写死任何人的路径。
 * 优先级：本机配置的需求父目录（~/.pm-flow/settings.json 或 PMF_ROOT）下的第一个工作区；
 * 都没有就抛错提示用法——别让人以为「预览坏了」，其实只是没给参数。
 */
async function defaultDir() {
	const { readSettings } = await import(new URL("./lib/settings.mjs", import.meta.url).href);
	const root = process.env.PMF_ROOT || readSettings().root || "";
	if (!root) throw new Error("没配置需求父目录：先跑 pmw setup set --workspace <目录>，或直接传工作区路径。");
	const entries = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : [];
	const hit = entries.find(
		(e) =>
			e.isDirectory() &&
			(fs.existsSync(path.join(root, e.name, "req.json")) || fs.existsSync(path.join(root, e.name, "project.json"))),
	);
	if (!hit) throw new Error(`${root} 下没有已初始化的需求工作区（找 req.json / project.json）。`);
	return path.join(root, hit.name);
}

const DIR = process.argv[2] || (await defaultDir());
const ENV = { ...process.env, PMF_ROOT: path.dirname(DIR) };

function pmw(args) {
	try {
		const out = execFileSync(process.execPath, [path.join(PKG, "tools", "pmw.mjs"), ...args, "--json"], {
			encoding: "utf8",
			env: ENV,
			maxBuffer: 40 * 1024 * 1024,
		});
		return JSON.parse(out);
	} catch (e) {
		const txt = e.stdout || e.message;
		try {
			return JSON.parse(txt);
		} catch {
			throw new Error(`pmw ${args.join(" ")} 失败：${String(txt).slice(0, 300)}`);
		}
	}
}

const boardJson = pmw(["board"]);
const statusJson = pmw(["status", "--dir", DIR]);
const tasksJson = pmw(["task", "list", "--all", "--dir", DIR]);
// 被指正记录：真实面板的路由会拉一次 lesson list --all，预览要对齐，否则看不出这块
const lessonsJson = pmw(["lesson", "list", "--all", "--dir", DIR]);
const { stagesOf } = await import(new URL("../tools/lib/state.mjs", import.meta.url).href);

const result = statusJson.result ?? {};
const detail = {
	ok: true,
	...statusJson,
	result: {
		...result,
		mermaid: result.mermaid ?? statusJson.mermaid ?? "",
		taskMermaid: result.taskMermaid ?? statusJson.taskMermaid ?? "",
		stages: stagesOf(result.kind).map((s) => ({ key: s.key, name: s.name, goal: s.goal, do: s.do, exit: s.exit })),
		allTasks: tasksJson.result?.tasks ?? [],
		lessons: lessonsJson.result?.items ?? [],
	},
};
const board = {
	ok: true,
	root: boardJson.result?.root,
	projects: boardJson.result?.active ?? [],
	closed: boardJson.result?.closed ?? [],
	total: boardJson.result?.active?.length ?? 0,
	mermaid: boardJson.mermaid ?? "",
};

/* ---------- 迷你 React（与 selftest-client 同源） ---------- */
const effects = [];
const seenDeps = [];
const hookStore = [];
let hookCursor = 0;
let pendingRender = false;

function createElement(type, props, ...children) {
	const flat = [];
	for (const c of children) {
		if (Array.isArray(c)) flat.push(...c.flat(9));
		else flat.push(c);
	}
	for (const c of flat) {
		if (c && typeof c === "object" && c.$$el !== true) throw new Error(`对象被当子节点：${JSON.stringify(c).slice(0, 160)}`);
	}
	return { $$el: true, type, props: props ?? {}, children: flat };
}
function useState(init) {
	const i = hookCursor++;
	if (!(i in hookStore)) hookStore[i] = typeof init === "function" ? init() : init;
	const set = (v) => {
		const next = typeof v === "function" ? v(hookStore[i]) : v;
		if (Object.is(next, hookStore[i])) return;
		hookStore[i] = next;
		pendingRender = true;
	};
	return [hookStore[i], set];
}
function useEffect(fn, deps) {
	const i = hookCursor++;
	const prev = seenDeps[i];
	const changed = !deps || !prev || deps.length !== prev.length || deps.some((d, k) => !Object.is(d, prev[k]));
	if (changed) {
		seenDeps[i] = deps ? [...deps] : null;
		effects.push(fn);
	}
}
function useMemo(fn, deps) {
	const i = hookCursor++;
	const prev = seenDeps[i];
	if (prev && deps && prev.length === deps.length && deps.every((d, k) => Object.is(d, prev[k]))) return prev.value;
	const value = fn();
	seenDeps[i] = deps ? Object.assign([...deps], { value }) : null;
	return value;
}
const useCallback = (fn, deps) => useMemo(() => fn, deps);
function useRef(v) {
	const i = hookCursor++;
	if (!(i in hookStore)) hookStore[i] = { current: v };
	return hookStore[i];
}
const react = { createElement, useState, useEffect, useCallback, useMemo, useRef };

const win = {
	__ModuleLoader__: {
		load({ id, factory }) {
			const module = { exports: {} };
			const require = (n) => {
				if (n === "react") return react;
				if (n === "@deepseek-ai/dsh-client-ui-primitives") return { IconSkillOutlineRegular: () => null };
				return {};
			};
			win.__loaded = { id, exports: factory(require) };
		},
	},
};
let payload = detail;
const sandbox = {
	window: win,
	fetch: async (url) => {
		const body = String(url).includes("panel=") ? detail : payload;
		return { ok: true, status: 200, json: async () => body };
	},
	console,
	setTimeout,
	clearTimeout,
	Promise,
	AbortController,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(CLIENT, "utf8"), sandbox);

const regs = [];
const slots = {
	inject: (_n, cb) => {
		const d = cb();
		return () => d && d();
	},
	register: (def, Comp) => {
		regs.push({ def, Comp });
		return () => {};
	},
};
win.__loaded.exports.apply({ get: (k) => (k === "slots" ? slots : undefined), slots, effect: (fn) => (fn(), () => {}) });
const mainReg = regs.find((r) => r.def.name === "main");

/* ---------- 渲染 ---------- */
function walk(node, out) {
	if (node == null || node === false || node === true) return;
	if (typeof node === "string" || typeof node === "number") {
		out.push(String(node));
		return;
	}
	if (Array.isArray(node)) {
		node.forEach((c) => walk(c, out));
		return;
	}
	if (node.$$el !== true) throw new Error(`非法节点：${typeof node}`);
	if (typeof node.type === "function") {
		hookCursor = 0;
		walk(node.type(node.props), out);
		return;
	}
	out.push(node);
}

async function renderTree() {
	const tree = [];
	hookCursor = 0;
	walk(createElement(mainReg.Comp, { services: {} }), tree);
	for (let round = 0; round < 16; round++) {
		hookCursor = 0;
		const pending = effects.splice(0, effects.length);
		for (const fn of pending) {
			const p = fn();
			if (p && typeof p.then === "function") await p;
		}
		await new Promise((r) => setTimeout(r, 40));
		if (!effects.length && !pendingRender) break;
		pendingRender = false;
		tree.length = 0;
		hookCursor = 0;
		walk(createElement(mainReg.Comp, { services: {} }), tree);
	}
	return tree;
}

/* ---------- 序列化成 HTML ---------- */
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function styleAttr(st) {
	if (!st) return "";
	return Object.entries(st)
		.filter(([, v]) => v != null && v !== false)
		.map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())}:${v}`)
		.join(";");
}
function toHtml(node) {
	if (node == null || node === false || node === true) return "";
	if (typeof node === "string" || typeof node === "number") return esc(node);
	if (Array.isArray(node)) return node.map(toHtml).join("");
	if (typeof node.type === "function") return toHtml(node.type(node.props));
	if (node.type === "style") return `<style>${node.children.map(toHtml).join("")}</style>`;
	const p = node.props ?? {};
	const attrs = Object.entries(p)
		.filter(([k]) => k !== "children" && !k.startsWith("on"))
		.map(([k, v]) => {
			if (k === "className") return `class="${esc(v)}"`;
			if (k === "style") {
				const s = styleAttr(v);
				return s ? `style="${esc(s)}"` : "";
			}
			if (v === true) return k;
			if (v == null || v === false) return "";
			return `${k}="${esc(v)}"`;
		})
		.filter(Boolean)
		.join(" ");
	const kids = node.children.map(toHtml).join("");
	const voidTag = ["input", "br", "img", "hr"].includes(node.type);
	if (voidTag) return `<${node.type} ${attrs}>`;
	return `<${node.type}${attrs ? " " + attrs : ""}>${kids}</${node.type}>`;
}

/* ---------- 出两张图：详情页 + 列表页 ---------- */
fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const wrap = (body, extra = "") => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>pm-flow 面板预览</title>
<style>
  html,body{margin:0;padding:0;background:#fff;font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif;color:#202520}
  .frame{width:520px;min-height:760px;border-right:1px solid #e6e6e3}
  ${extra}
</style></head>
<body><div class="frame">${body}</div></body></html>`;

// 1) 详情页：board 里塞一条「就是这个工作区」的占位，面板才会自动进入详情。
//    不能只切 slice(0,1)：临时工作区往往不在配置的父目录下，board 里压根没有它。
payload = {
	...board,
	projects: [
		{
			dir: DIR,
			id: result.id,
			title: result.title,
			kind: result.kind,
			stage: result.stage,
			stageName: result.stageName,
			progress: result.progress,
			tasksDone: 0,
			tasksTotal: 0,
			waitingTotal: 0,
			openReviews: 0,
		},
	],
};
hookStore.length = 0;
seenDeps.length = 0;
effects.length = 0;
pendingRender = false;
hookCursor = 0;
const detailTree = await renderTree();
fs.writeFileSync(path.join(OUT_DIR, "detail.html"), wrap(toHtml(detailTree)), "utf8");

// 2) 列表页：把 board 撑成 3 条，面板就不会自动进入某个需求
const rows = board.projects ?? [];
payload = {
	...board,
	projects: rows.length >= 3 ? rows.slice(0, 3) : [...rows, ...rows, ...rows].slice(0, Math.max(3, rows.length)),
};
hookStore.length = 0;
seenDeps.length = 0;
effects.length = 0;
pendingRender = false;
hookCursor = 0;
const listTree = await renderTree();
fs.writeFileSync(path.join(OUT_DIR, "list.html"), wrap(toHtml(listTree)), "utf8");

console.log(`写好两张预览：`);
console.log(`  ${path.join(OUT_DIR, "detail.html")}`);
console.log(`  ${path.join(OUT_DIR, "list.html")}`);
console.log(`数据来源：${DIR}（${result.id} ${result.title}，${result.progress}）`);
