/**
 * 客户端半的渲染自测：把 lib/client.js 放进假壳子里真跑一遍，
 * 用「会重渲染」的迷你 React 渲染面板，确认：
 *   1. 三个入口都注册上（Rester 标记 / 侧栏图标 / 面板）
 *   2. 面板不抛 React 错误（最重要：以前这里会白屏）
 *   3. 看板列表、阶段按钮、任务勾选、archify 链接都真的渲染出来了
 *
 * 用法：node tools/selftest-client.mjs [工作区目录]
 *   不给参数就用 .selftest-client 里现造的一个小需求工作区。
 *
 * 为什么要有这个文件：面板白屏过一次，原因是 pmw 的 JSON 字段类型
 * （gateFailures 是对象数组、openReviews 是数组、tasks 是对象）被直接
 * 当 React 子节点渲染。这个测试就是为了让这种错再也回不来。
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { stagesOf } from "./lib/state.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, "..");
const CLIENT = path.join(PKG, "lib", "client.js");
const TMP_ROOT = path.join(PKG, ".selftest-client");

let failures = 0;
const ok = (label) => console.log(`  ✓ ${label}`);
const bad = (label, extra) => {
  failures += 1;
  console.log(`  ✗ ${label}${extra ? ` — ${extra}` : ""}`);
};

/* ---- 造一个最小工作区（或直接用用户给的）---- */
function pmw(args, env) {
  return JSON.parse(
    execFileSync(process.execPath, [path.join(HERE, "pmw.mjs"), ...args, "--json"], {
      encoding: "utf8",
      env: env ?? process.env,
      maxBuffer: 32 * 1024 * 1024,
      cwd: PKG,
    }),
  );
}

let DIR = process.argv[2];
let ENV = process.env;
if (!DIR) {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  DIR = path.join(TMP_ROOT, "UISELFTEST");
  fs.mkdirSync(DIR, { recursive: true });
  ENV = { ...process.env, PMF_ROOT: TMP_ROOT };
  pmw(["init", "--here", "--dir", DIR, "--kind", "req", "--title", "面板渲染自测", "--id", "REQ-UITEST"], ENV);
  pmw(["goto", "S4_DEV_REVIEW", "--dir", DIR], ENV);
  pmw(["review", "add", "金额列能填负数吗", "--who", "开发", "--dir", DIR], ENV);
  pmw(["review", "defer", "1", "--to", "业务", "--dir", DIR], ENV);
  pmw(["task", "add", "开评审会，逐条记录问题", "--who", "我", "--dir", DIR], ENV);
  pmw(["task", "add", "答不了的转业务确认", "--who", "业务", "--dir", DIR], ENV);
  // 一条未沉淀的指正，让「被指正过的地方」这块真的渲染出来
  pmw(
    [
      "lesson", "add", "把变更时间当成了报价单创建日期",
      "--right", "变更时间看变更单，创建日期看报价单",
      "--kind", "事实错",
      "--dir", DIR,
    ],
    ENV,
  );
  console.log(`用临时工作区：${DIR}\n`);
} else {
  console.log(`用现成工作区：${DIR}\n`);
}

/* ---- 取真实数据 ---- */
const boardJson = pmw(["board"], ENV);
const statusJson = pmw(["status", "--dir", DIR], ENV);
const tasksJson = pmw(["task", "list", "--all", "--dir", DIR], ENV);
const lessonsJson = pmw(["lesson", "list", "--all", "--dir", DIR], ENV);
if (!statusJson?.ok) {
  bad("status 跑不通，没法测渲染", JSON.stringify(statusJson).slice(0, 300));
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  process.exit(1);
}

/* ---- 按路由形状造夹具 ----
   GET /pm-flow/state            → {ok, root, projects, mermaid, total}
   GET /pm-flow/state?panel=xxx  → {ok:true, ...statusJson}                */
const boardFixture = {
  ok: true,
  root: boardJson?.result?.root ?? "",
  projects: boardJson?.result?.active ?? [],
  mermaid: boardJson?.mermaid ?? "",
  total: (boardJson?.result?.active ?? []).length,
};
const detailFixture = {
  ok: true,
  ...statusJson,
  // 和 lib/index.js 的路由保持一致：result 里也带一份 mermaid，并补 stages / allTasks
  result: {
    ...(statusJson.result ?? {}),
    mermaid: statusJson.result?.mermaid ?? statusJson.mermaid ?? "",
    taskMermaid: statusJson.result?.taskMermaid ?? statusJson.taskMermaid ?? "",
    stages: stagesOf(statusJson.result?.kind).map((s) => ({ key: s.key, name: s.name, goal: s.goal, do: s.do, exit: s.exit })),
    allTasks: tasksJson?.result?.tasks ?? [],
    // 真实路由会顺带拉一次 lesson list --all
    lessons: lessonsJson?.result?.items ?? [],
  },
};

// 和 lib/client.js 的 loadDetail 保持一致：它做的是 setDetail({...d, ...(d.result||{})})
Object.assign(detailFixture, detailFixture.result);

console.log("\n数据：");
const realCount = boardFixture.projects.length;
realCount >= 1
  ? ok(`board 返回 ${realCount} 条在跟需求（${boardFixture.projects[0]?.title ?? "-"}）`)
  : bad("board 一条都没有");
statusJson.mermaid
  ? ok(`status 带 mermaid（${statusJson.mermaid.length} 字符）`)
  : bad("status 没有 mermaid", `顶层字段：${Object.keys(statusJson).join(",")}`);
statusJson.taskMermaid ? ok(`status 带 taskMermaid（${statusJson.taskMermaid.length} 字符）`) : bad("status 没有 taskMermaid");

// 渲染测试只留一条：多条时面板停在列表页（不自动进入某个需求），
// 那样详情断言就无从谈起。数据条数上面已经单独断言过了。
if (boardFixture.projects.length > 1) {
  boardFixture.projects = boardFixture.projects.slice(0, 1);
  console.log(`  · 渲染用第一条：${boardFixture.projects[0].title}（列表页另测）`);
}

/* ---- 迷你 React：真的按 hooks 顺序走，setter 触发重渲染 ---- */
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
    if (c && typeof c === "object" && c.$$el !== true) {
      throw new Error(`对象被当子节点渲染：${JSON.stringify(c).slice(0, 200)}`);
    }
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

/* ---- 假壳子 ---- */
const fetchCalls = [];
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
const sandbox = {
  window: win,
  fetch: async (url) => {
    fetchCalls.push(String(url));
    const body = String(url).includes("panel=") ? detailFixture : boardFixture;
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
if (!win.__loaded) {
  bad("client.js 没有调用 window.__ModuleLoader__.load");
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  process.exit(1);
}

const registrations = [];
const slots = {
  inject: (_n, cb) => { const d = cb(); return () => d && d(); },
  register: (def, Comp) => { registrations.push({ def, Comp }); return () => {}; },
};
win.__loaded.exports.apply({ get: (k) => (k === "slots" ? slots : undefined), slots, effect: (fn) => { fn(); return () => {}; } });

/* ---- 注册断言 ---- */
console.log("\n注册：");
const byName = (n) => registrations.find((r) => r.def.name === n);
const badge = byName("conversation.input.right");
badge && badge.def.id === "pm-flow-agent" && badge.def.order === 90
  ? ok("Rester 标记挂在 conversation.input.right（模型名左边，不是替换）")
  : bad("Rester 标记注册不对", JSON.stringify(badge?.def));
const sideIcon = byName("sidebar.panellist");
sideIcon && sideIcon.def.label?.() === "需求进度看板"
  ? ok("侧栏图标已注册，名字「需求进度看板」")
  : bad("侧栏图标注册不对", JSON.stringify(sideIcon?.def));
const mainReg = byName("main");
mainReg && mainReg.def.key === "pm-flow" ? ok("面板挂在 main 槽，key=pm-flow") : bad("面板注册不对");
registrations.length === 3 ? ok("共 3 个注册，没有多也没少") : bad(`注册数 ${registrations.length}`);

/* ---- 渲染 ---- */
function walk(node, out) {
  if (node == null || node === false || node === true) return;
  if (typeof node === "string" || typeof node === "number") { out.text.push(String(node)); return; }
  if (Array.isArray(node)) { node.forEach((c) => walk(c, out)); return; }
  if (node.$$el !== true) throw new Error(`非法节点：${typeof node}`);
  if (typeof node.type === "function") {
    hookCursor = 0;
    walk(node.type(node.props), out);
    return;
  }
  out.tags.add(String(node.type));
  walk(node.children, out);
}

const out = { text: [], tags: new Set() };
const renderOnce = () => { out.text.length = 0; out.tags.clear(); walk(createElement(mainReg.Comp, { services: {} }), out); };

console.log("\n渲染：");
let renderError = "";
try {
  renderOnce();
  for (let round = 0; round < 14; round++) {
    hookCursor = 0;
    const pending = effects.splice(0, effects.length);
    for (const fn of pending) {
      const p = fn();
      if (p && typeof p.then === "function") await p;
    }
    await new Promise((r) => setTimeout(r, 40));
    renderOnce();
    if (!effects.length && !pendingRender) break;
    pendingRender = false;
  }
  renderOnce();
} catch (e) {
  renderError = String(e?.message ?? e);
}

renderError ? bad("渲染抛错（这就是白屏的原因）", renderError) : ok("渲染不抛错");

const flat = out.text.join(" | ");
// <style> 里的 CSS 也要过一遍：不能有对象被塞进来（那是另一条白屏路径）
const contentText = out.text.filter((t) => !t.includes(".pmf-root{")).join(" | ");
const hasCss = out.text.some((t) => t.includes(".pmf-root{"));

hasCss ? ok("样式表已渲染") : bad("没有样式表");
/需求进度看板/.test(contentText) ? ok("看板标题在") : bad("看板标题不在");

/* 单个需求时面板会自动进去，所以这时看到的是详情页（与原版看板一致） */
/← 返回全部需求/.test(contentText) ? ok("详情页有「返回全部需求」") : bad("缺返回按钮");
new RegExp(`阶段 \\d+/\\d+`).test(contentText) ? ok("有阶段进度（a/b）") : bad("缺阶段进度");

/* 阶段按钮：所有阶段名都要在，当前阶段带 badge */
const stages = detailFixture.stages ?? [];
const missingStage = stages.filter((x) => !contentText.includes(x.name));
missingStage.length === 0
  ? ok(`阶段按钮齐了（${stages.length} 个）`)
  : bad(`阶段按钮缺：${missingStage.map((x) => x.name).join("/")}`);
contentText.includes(detailFixture.stageName) ? ok(`当前阶段「${detailFixture.stageName}」标出来了`) : bad("当前阶段没标");

/* 任务：按阶段过滤后，带编号与负责人，且是 checkbox */
const stageTasks = (detailFixture.allTasks ?? []).filter((t) => t.stage === detailFixture.stage);
const taskIds = stageTasks.map((t) => String(t.title || "")).filter(Boolean);
const shownIds = taskIds.filter((tt) => contentText.includes(tt));
shownIds.length === taskIds.length
  ? ok(`本阶段任务都渲染了（${taskIds.length} 条）`)
  : bad(`有任务的标题没渲染出来：${taskIds.filter((i) => !shownIds.includes(i)).join("/")}`);
out.tags.has("input") ? ok("任务是复选框（可勾选）") : bad("任务没有复选框");
/* 用户要求：任务与待确认合成一张三泳道图；新增时先选角色、再填人名、再填内容 */
/任务与待确认/.test(contentText) ? ok("任务与待确认合成了一张泳道图") : bad("缺泳道图");
/产品/.test(contentText) && /开发/.test(contentText) && /业务/.test(contentText) ? ok("三条泳道都在（产品 / 开发 / 业务）") : bad("泳道没渲染出来");
/全部 \d+/.test(contentText) ? ok("泳道筛选 chip 在（全部 + 三条）") : bad("缺泳道筛选 chip");
out.tags.has("details") && /加一件事/.test(contentText) ? ok("只有一个「加一件事」入口（任务 / 待确认合一）") : bad("缺统一的加事物表单");
/① 这件事归谁/.test(contentText) ? ok("第一步：角色三选一") : bad("缺角色三选一");
/② 具体找谁/.test(contentText) ? ok("第二步：要填具体找谁（人名）") : bad("没要求填人名");
/③ 内容/.test(contentText) ? ok("第三步：填内容（任务动作 / 待确认问题）") : bad("缺内容输入");
/(^|\|\s*)任务(\s*\||$)/.test(contentText) && /待确认/.test(contentText) ? ok("类型可选任务 / 待确认") : bad("缺类型选择");
!/新增任务/.test(contentText) && !/新增待确认/.test(contentText) ? ok("旧的「新增任务 / 新增待确认」两个入口已合并") : bad("还留着两个旧入口");
/* 单选文字必须在圆圈右边：css 里不能有「.pmf-form label 一律 grid」这种把文字挤到下一行的规则 */
const CssText = out.text.find((t) => t.includes(".pmf-root{")) ?? "";
/\.pmf-seg-item\{[^}]*display:inline-flex/.test(CssText)
  ? ok("单选项是横排（圆圈 + 文字在同一行）")
  : bad("单选项没有横排样式");
/\.pmf-form label\{display:grid/.test(CssText)
  ? bad("表单 label 又回到一律 grid（文字会被挤到圆圈下面）")
  : ok("表单 label 不再一律 grid（不会再上下叠）");
const waitRows = (statusJson.result?.openReviews ?? []).length +
  (detailFixture.allTasks ?? []).filter((t) => t.status !== "done" && t.who && t.who !== "我" && t.from !== "tpl").length;
if (waitRows) {
  /·\s*(待处理|进行中|已完成|等回答|已阻塞)/.test(contentText) ? ok(`泳道条目带负责人与状态（${waitRows} 条）`) : bad("泳道条目没写负责人");
} else {
  ok("泳道为空时显示提示（不需要额外空态）");
}
/* 泳道是「一人一条横道」的图：道体 + 节点，而不是三列并排的卡片 */
out.tags.has("li") && /pmf-node/.test(CssText) ? ok("泳道里有节点（不是纯文字列表）") : bad("泳道没有节点样式");
/\.pmf-lane-body::before/.test(CssText) ? ok("道体中间有流程线（仿 archify 泳道）") : bad("没有流程线");
!/archify/.test(contentText) ? ok("archify 链接已从面板拿掉") : bad("还留着 archify 链接");
!/开一轮反思|收尾本轮/.test(contentText) ? ok("反思已从面板拿掉") : bad("还留着反思卡片");
!/重新体检路线|按这条改/.test(contentText) ? ok("路线已从面板拿掉") : bad("还留着路线卡片");

/* 评审台账 */
const openReviews = (statusJson.result?.openReviews ?? []).length;
if (openReviews) {
  /待确认/.test(contentText) ? ok(`泳道里渲染了 ${openReviews} 条未闭环评审`) : bad("未闭环评审没渲染进待确认");
} else {
  ok("没有未闭环评审，跳过");
}

/* 老毛病回归：这几类值绝不能被当成子节点 */
console.log("\n回归（白屏的三条老路）：");
/* 被指正记录：面板上要能看见「AI 记住了你纠正过它什么」 */
const lessonItems = Array.isArray(detailFixture.lessons) ? detailFixture.lessons : [];
if (lessonItems.length) {
  /被指正过的地方/.test(contentText) ? ok(`面板展示了 ${lessonItems.length} 条被指正记录`) : bad("有指正记录但没渲染");
  /未沉淀/.test(contentText) ? ok("未沉淀的指正有标记") : bad("未沉淀的指正没标记");
  /→/.test(contentText) ? ok("指正条目带「下次怎么做」") : bad("指正条目没带正确做法");
} else {
  ok("没有指正记录，跳过该块");
}

/* ---- 面板可操作性：按钮真的渲染出来了 ---- */
out.tags.has("button") ? ok("面板上有按钮（不再只是只读）") : bad("面板没有任何按钮");
/进入下一阶段|返回上一阶段/.test(contentText) ? ok("阶段操作按钮渲染了") : bad("阶段操作按钮没渲染");
!/体检/.test(contentText) && !/同步知识库/.test(contentText) ? ok("体检 / 同步知识库按钮已拿掉（改由 AI 自动同步）") : bad("体检或同步按钮还在");
/* 面板上不该再出现的三样：编号、反思、路线（archify 已在上面查过） */
!/REQ-|PRJ-/.test(contentText) ? ok("面板上不再显示 REQ/PRJ 编号") : bad("还在显示编号");
if ((detailFixture.changes?.total ?? 0) > 0) {
  /条改动/.test(contentText) ? ok(`「被改过」提示渲染了（${detailFixture.changes.total} 条，用户 ${detailFixture.changes.byUser} 条）`) : bad("有改动但没提示");
  /我已知晓/.test(contentText) ? ok("有「我已知晓」按钮") : bad("缺 ack 按钮");
} else {
  ok("当前没有未读改动，跳过提示断言");
}

out.tags.size > 0 && contentText.length > 0 ? ok("界面有实际内容，不是空白") : bad("界面是空的");
!/object Object/i.test(flat) ? ok("没有 [object Object] 漏到界面上") : bad("界面上出现了 [object Object]");

/* ---- 清理 ---- */
if (!process.argv[2]) fs.rmSync(TMP_ROOT, { recursive: true, force: true });

console.log(failures === 0 ? "\n全部通过 ✓" : `\n${failures} 项失败 ✗`);
process.exit(failures === 0 ? 0 : 1);
