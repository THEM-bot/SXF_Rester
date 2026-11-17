// 路由级端到端自测：走真实 lib/index.js 的 HTTP handler，只把宿主服务换成假的。
// 用法：node tools/selftest-routes.mjs [真实工作区路径]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, "..");
const TMP_ROOT = path.join(PKG, ".selftest-routes");

let pass = 0;
let fail = 0;
function ok(msg) {
	pass += 1;
	console.log(`  ✓ ${msg}`);
}
function bad(msg, detail) {
	fail += 1;
	console.log(`  ✗ ${msg}`);
	if (detail) console.log(`      ${String(detail).slice(0, 400)}`);
}

/* ---------------- 假 subprocess（本机沙箱禁管道，只能用文件描述符） ---------------- */
function makeFakeSubprocess() {
	return {
		resolveExecutable() {
			return Promise.resolve(process.execPath);
		},
		spawn({ argv, cwd, env }) {
			const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
			const outPath = path.join(os.tmpdir(), `pmfr-${stamp}.out`);
			const errPath = path.join(os.tmpdir(), `pmfr-${stamp}.err`);
			const outFd = fs.openSync(outPath, "w");
			const errFd = fs.openSync(errPath, "w");
			const handle = spawn(argv[0], argv.slice(1), {
				cwd,
				env: { ...process.env, ...env },
				stdio: ["ignore", outFd, errFd],
				windowsHide: true,
			});
			const done = new Promise((resolve) => {
				handle.on("close", (code) => {
					try {
						fs.closeSync(outFd);
						fs.closeSync(errFd);
					} catch {}
					resolve({ exitCode: code, signal: null });
				});
				handle.on("error", () => {
					try {
						fs.closeSync(outFd);
						fs.closeSync(errFd);
					} catch {}
					resolve({ exitCode: 1, signal: null });
				});
			});
			const read = (p) => ({
				readFrom(fromByte = 0) {
					try {
						const buf = fs.readFileSync(p);
						return { text: buf.subarray(fromByte).toString("utf8"), nextOffset: buf.length, lossy: false };
					} catch {
						return { text: "", nextOffset: 0, lossy: false };
					}
				},
			});
			return {
				done,
				terminate() {
					try {
						handle.kill();
					} catch {}
				},
				collected: { stdout: read(outPath), stderr: read(errPath) },
			};
		},
	};
}

/* ---------------- 假宿主 ---------------- */
const routes = new Map();
const registered = { tools: [], skills: [], commands: [] };

function makeCtx() {
	const services = { subprocess: makeFakeSubprocess() };
	const webServer = {
		register(route) {
			routes.set(`${route.kind}:${route.path}`, route);
			return () => routes.delete(`${route.kind}:${route.path}`);
		},
	};
	services.webServer = webServer;
	const ctx = {
		logger: { warn: (m) => console.log(`  [warn] ${m}`) },
		get: (k) => services[k],
		inject(keys, fn) {
			fn(ctx);
		},
		effect(fn) {
			return fn();
		},
	};
	Object.defineProperty(ctx, "tools", {
		get: () => ({ register: (d) => (registered.tools.push(d), () => {}) }),
	});
	Object.defineProperty(ctx, "skills", {
		get: () => ({ register: (s) => (registered.skills.push(s), () => {}) }),
	});
	Object.defineProperty(ctx, "commands", {
		get: () => ({ register: (c) => (registered.commands.push(c), () => {}) }),
	});
	return ctx;
}

/* ---------------- 假 req / res ---------------- */
function callRoute(kindPath, { method = "GET", url = "/", body = null } = {}) {
	const route = routes.get(kindPath);
	if (!route) return Promise.resolve({ status: 0, body: { error: "route not registered" } });
	const payload = body == null ? null : Buffer.from(JSON.stringify(body), "utf8");
	const chunks = payload ? [payload] : [];
	const req = {
		method,
		url,
		headers: { host: "127.0.0.1" },
		on(event, fn) {
			if (event === "data" && payload) setTimeout(() => fn(payload), 0);
			if (event === "end") setTimeout(fn, 1);
			return this;
		},
		[Symbol.asyncIterator]() {
			let i = 0;
			return {
				next: () =>
					Promise.resolve(i < chunks.length ? { value: chunks[i++], done: false } : { value: undefined, done: true }),
			};
		},
	};
	return new Promise((resolve) => {
		let status = 200;
		let text = "";
		const res = {
			writeHead(code) {
				status = code;
				return res;
			},
			setHeader() {
				return res;
			},
			end(chunk) {
				if (chunk) text += String(chunk);
				let parsed;
				try {
					parsed = JSON.parse(text);
				} catch {
					parsed = { raw: text.slice(0, 300) };
				}
				resolve({ status, body: parsed });
			},
			write(chunk) {
				if (chunk) text += String(chunk);
			},
		};
		Promise.resolve(route.handler(req, res)).catch((e) => resolve({ status: 599, body: { error: String(e) } }));
	});
}

/* ---------------- 开跑 ---------------- */
const { name, apply } = await import(new URL("../lib/index.js", import.meta.url).href);

console.log("路由级端到端自测\n");
console.log(`  插件 ${name}`);
console.log(`  临时根 ${TMP_ROOT}\n`);

fs.rmSync(TMP_ROOT, { recursive: true, force: true });
fs.mkdirSync(TMP_ROOT, { recursive: true });

const ctx = makeCtx();
apply(ctx, { root: TMP_ROOT });

console.log("注册：");
routes.has("exact:/pm-flow/state") ? ok("路由 /pm-flow/state 已注册") : bad("缺 /pm-flow/state");
routes.has("exact:/pm-flow/act") ? ok("路由 /pm-flow/act 已注册（可写）") : bad("缺 /pm-flow/act");
routes.has("exact:/pm-flow/graph") ? ok("路由 /pm-flow/graph 已注册") : bad("缺 /pm-flow/graph");

console.log("\nPOST create（面板新建需求）：");
const created = await callRoute("exact:/pm-flow/act", {
	method: "POST",
	body: { op: "create", title: "路由自测需求", kind: "req" },
});
created.status === 200 && created.body?.ok ? ok(`建出来了：${created.body.id} ${created.body.title}`) : bad("create 失败", JSON.stringify(created.body));
const DIR = created.body?.dir;
DIR && fs.existsSync(path.join(DIR, "req.json")) ? ok("工作区落盘（req.json 在）") : bad("工作区没建出来");
created.body?.id?.startsWith("REQ-") ? ok(`编号是 REQ- 开头（${created.body.id}）`) : bad("编号不是 REQ-");

console.log("\nGET /pm-flow/state（列表页）：");
const board = await callRoute("exact:/pm-flow/state");
board.status === 200 && board.body?.ok ? ok(`列表页 200，${board.body.projects?.length ?? 0} 条`) : bad("列表页失败", JSON.stringify(board.body));
board.body?.mermaid ? ok("列表页带 board mermaid") : bad("列表页缺 mermaid");

console.log("\nGET /pm-flow/state?panel=（详情页）：");
const detail = await callRoute("exact:/pm-flow/state", { url: `/pm-flow/state?panel=${encodeURIComponent(DIR)}` });
const d = detail.body?.result ?? {};
detail.status === 200 && detail.body?.ok ? ok("详情页 200") : bad("详情页失败", JSON.stringify(detail.body).slice(0, 300));
Array.isArray(d.stages) && d.stages.length >= 9 ? ok(`stages 齐了（${d.stages.length} 段，首段 ${d.stages[0].name}）`) : bad("缺 stages", JSON.stringify(Object.keys(d)));
d.stages?.[0]?.goal ? ok("stages 带 goal（面板要显示）") : bad("stages 没有 goal");
Array.isArray(d.allTasks) ? ok(`allTasks 给了 ${d.allTasks.length} 条（面板按阶段过滤）`) : bad("缺 allTasks");
d.stageName ? ok(`当前阶段 ${d.stageName}（${d.progress}）`) : bad("缺 stageName");

console.log("\nPOST act task-add（面板新增任务）：");
const added = await callRoute("exact:/pm-flow/act", {
	method: "POST",
	body: { op: "task-add", dir: DIR, title: "路由自测任务", who: "我", stage: d.stage },
});
added.status === 200 && added.body?.ok ? ok(`任务加上了：${added.body.state?.tasks?.total ?? "?"} 条`) : bad("task-add 失败", JSON.stringify(added.body).slice(0, 300));
const afterAdd = await callRoute("exact:/pm-flow/state", { url: `/pm-flow/state?panel=${encodeURIComponent(DIR)}` });
const mine = (afterAdd.body?.result?.allTasks ?? []).find((t) => t.title === "路由自测任务");
mine ? ok(`新任务在列表里（${mine.id} · ${mine.stage}）`) : bad("新任务没出现在 allTasks");

console.log("\nPOST act task-done（勾选完成）：");
const done = await callRoute("exact:/pm-flow/act", {
	method: "POST",
	body: { op: "task-done", dir: DIR, id: mine?.id },
});
done.status === 200 && done.body?.ok ? ok("勾上了") : bad("task-done 失败", JSON.stringify(done.body).slice(0, 300));

// 回归：勾一个任务之后，返回的 state 必须仍然带 allTasks / lessons，
// 否则前端整块替换后泳道清空（曾经的 bug：勾一下，任务和待确认全消失）
const doneState = done.body?.state ?? {};
Array.isArray(doneState.allTasks) && doneState.allTasks.length
	? ok(`勾选后 allTasks 还在（${doneState.allTasks.length} 条）`)
	: bad("勾选后 allTasks 丢了（面板泳道会清空）", JSON.stringify(doneState.allTasks ?? null));
Array.isArray(doneState.lessons) ? ok("勾选后 lessons 还在（哪怕是空数组）") : bad("勾选后 lessons 字段丢了");
Array.isArray(doneState.stages) && doneState.stages.length
	? ok(`勾选后 stages 还在（${doneState.stages.length} 段）`)
	: bad("勾选后 stages 丢了");
Array.isArray(doneState.openReviews) ? ok(`勾选后待确认仍可读（${doneState.openReviews.length} 条）`) : bad("勾选后 openReviews 丢了");

const reopened = await callRoute("exact:/pm-flow/act", {
	method: "POST",
	body: { op: "task-reopen", dir: DIR, id: mine?.id },
});
reopened.status === 200 && reopened.body?.ok ? ok("取消勾选也通了（task-reopen）") : bad("task-reopen 失败");

console.log("\n改动来源追踪（--by user 是否真的记上）：");
const changed = await callRoute("exact:/pm-flow/act", { method: "POST", body: { op: "advance", dir: DIR } });
const byUser = (changed.body?.state?.changes?.byUser ?? 0) > 0;
byUser ? ok(`面板的操作记成了用户改的（${changed.body.state.changes.byUser} 条）`) : bad("面板操作没记成 user", JSON.stringify(changed.body?.state?.changes).slice(0, 200));

console.log("\n非法操作要被挡：");
const bogus = await callRoute("exact:/pm-flow/act", { method: "POST", body: { op: "rm -rf /", dir: DIR } });
bogus.status >= 400 ? ok(`未知 op 被拒（HTTP ${bogus.status}）`) : bad("未知 op 居然通过了", JSON.stringify(bogus.body));
const noDir = await callRoute("exact:/pm-flow/act", { method: "POST", body: { op: "advance" } });
noDir.status >= 400 ? ok(`缺 dir 被拒（HTTP ${noDir.status}）`) : bad("缺 dir 居然通过了");
const getAct = await callRoute("exact:/pm-flow/act", { method: "GET" });
getAct.status === 405 ? ok("GET /act 返回 405") : bad(`GET /act 应该是 405，实际 ${getAct.status}`);

console.log("\n未初始化的工作区不该白屏：");
const emptyDir = path.join(TMP_ROOT, "空目录");
fs.mkdirSync(emptyDir, { recursive: true });
const skeleton = await callRoute("exact:/pm-flow/state", { url: `/pm-flow/state?panel=${encodeURIComponent(emptyDir)}` });
skeleton.status === 200 && skeleton.body?.ok ? ok("返回 200 + 骨架（不是 404）") : bad(`未初始化返回 ${skeleton.status}`);
skeleton.body?.initialized === false ? ok("标了 initialized:false") : bad("没标 initialized");
Array.isArray(skeleton.body?.stages) ? ok("骨架也带 stages（面板不白屏）") : bad("骨架缺 stages");

fs.rmSync(TMP_ROOT, { recursive: true, force: true });

console.log(`\n${fail === 0 ? "全部通过 ✓" : `${fail} 项失败 ✗`}  （通过 ${pass}）`);
process.exit(fail === 0 ? 0 : 1);
