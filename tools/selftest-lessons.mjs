/**
 * 被指正记录自测（不需要 Obsidian）：
 *   1. 记一条 → 落进工作区 lessons.json，状态 pending
 *   2. 缺 right 必须被拦住（只记「我错了」没有信息量）
 *   3. status / guide 会把「以前被指正过什么」摆出来（回喂）
 *   4. note sync 的沉淀逻辑在没连知识库时给出明确失败，不静默丢数据
 *   5. 渲染出来的四段格式稳定（知识库笔记靠它当标准）
 *
 * 用假 ctx 跑 obsidian 工具的那一层，走真实的 lib/obsidian/run.js。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import * as L from "../tools/lib/lessons.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, "..");
const PMW = path.join(PKG, "tools", "pmw.mjs");

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${extra ? `  ${extra}` : ""}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${extra ? `  ${extra}` : ""}`);
  }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pmf-lesson-"));
const W = path.join(TMP, "REQ-LESSON");
fs.mkdirSync(W, { recursive: true });

const run = (args, env = {}) => {
  const out = execFileSync(process.execPath, [PMW, ...args, "--json"], {
    encoding: "utf8",
    env: { ...process.env, ...env, PMF_CONFIG_DIR: path.join(TMP, "cfg") },
  });
  return JSON.parse(out);
};

console.log("准备一个工作区：");
run(["init", "--here", "--dir", W, "--kind", "req", "--title", "指正自测", "--id", "REQ-LESSON"]);
ok("工作区已初始化", fs.existsSync(path.join(W, "req.json")));

console.log("\n记一条被指正（CLI）：");
const add = run([
  "lesson", "add", "我把变更时间当成了报价单创建日期",
  "--right", "两个字段不是一个：变更时间看变更单，创建日期看报价单",
  "--kind", "事实错",
  "--dir", W,
]);
ok("记成功了", add.ok && add.result?.lesson?.id, add.result?.lesson?.id ?? "");
ok("落进 lessons.json", fs.existsSync(path.join(W, "lessons.json")));
ok("状态是 pending", add.result?.lesson?.status === "pending");
ok("待沉淀计数 = 1", add.result?.pending === 1);

console.log("\n必填项校验：");
let threw = "";
try {
  run(["lesson", "add", "只是我错了", "--dir", W]);
} catch (e) {
  threw = String(e.stdout ?? "") + String(e.message ?? "");
}
ok("缺 --right 被拦住", /不写「下次怎么做」|还差 --right/.test(threw), threw.slice(0, 80).replace(/\s+/g, " "));
threw = "";
try {
  run(["lesson", "add", "--right", "有做法但没说发生了什么", "--dir", W]);
} catch (e) {
  threw = String(e.stdout ?? "") + String(e.message ?? "");
}
ok("缺「发生了什么」被拦住", /用法：pmw lesson add|要写清/.test(threw));

console.log("\n补字段 / 列表：");
const ed = run(["lesson", "edit", add.result.lesson.id, "--check", "只在按创建日期取数的场景成立", "--dir", W]);
ok("edit 能补 check", ed.ok && /创建日期取数/.test(ed.result?.lesson?.check ?? ""));
const ls = run(["lesson", "list", "--all", "--dir", W]);
ok("list --all 能看到它", ls.result?.items?.length === 1);

console.log("\n回喂（模型下次能看到自己错在哪）：");
const st = run(["status", "--dir", W, "--noflow"]);
ok("status 里带 lessons.pending", st.result?.lessons?.pending === 1, String(st.result?.lessons?.pending));
ok("status 里带最近的指正", (st.result?.lessons?.recent ?? []).length === 1);
const guide = run(["guide", "--dir", W, "--no-kb"]);
ok("guide 返回 lessons 数组", Array.isArray(guide.result?.lessons) && guide.result.lessons.length === 1);
ok("guide 的指正里含正确做法", /两个字段不是一个/.test(guide.result.lessons[0].right));

console.log("\n渲染格式（知识库笔记的标准）：");
const body = L.renderLessonEntry(ls.result.items[0], "REQ-LESSON");
for (const sec of ["## 当时发生了什么", "## 我错在哪", "## 正确做法", "## 怎么判断适用", "## 出处"]) {
  ok(`有「${sec.replace("## ", "")}」段`, body.includes(sec));
}
ok("出处里带需求名", body.includes("REQ-LESSON"));

console.log("\n知识库没配时的行为：");
const { runObsidianAction } = await import("../lib/obsidian/run.js");
const savedKey = process.env.OBSIDIAN_API_KEY;
const savedCfg = process.env.PMF_CONFIG_DIR;
process.env.PMF_CONFIG_DIR = path.join(TMP, "cfg");
delete process.env.OBSIDIAN_API_KEY;
const r1 = await runObsidianAction({ action: "lesson", dir: W, what: "我又把未发当成未备", right: "未备/未发/已备/锁库/采购在途是五个数", wrongKind: "事实错" });
ok("没连知识库也能记", r1.ok === true);
ok("但明确说了没沉淀", /知识库没连上/.test(r1.text ?? ""), (r1.text ?? "").slice(-60).replace(/\s+/g, " "));
ok("待沉淀变 2 条", L.pendingLessonCount(W) === 2, String(L.pendingLessonCount(W)));
const r2 = await runObsidianAction({ action: "lesson", dir: W, what: "只有错没有做法" });
ok("工具侧缺 right 也拦住", r2.ok === false && /right/.test(r2.error ?? ""), (r2.error ?? "").slice(0, 60));
if (savedKey !== undefined) process.env.OBSIDIAN_API_KEY = savedKey;
if (savedCfg !== undefined) process.env.PMF_CONFIG_DIR = savedCfg;

console.log("\n沉淀失败不吞数据：");
const syncMod = await import("../lib/obsidian/sync.js");
const sunk = await syncMod.syncLessons(W, "REQ-LESSON");
ok("没配知识库时返回明确的失败", sunk.ok === false && /没有配置/.test(sunk.error ?? ""), sunk.error ?? "");
ok("记录仍然是 pending（没被误标已沉淀）", L.pendingLessonCount(W) === 2, String(L.pendingLessonCount(W)));

console.log("\n删除：");
const drop = run(["lesson", "drop", ls.result.items[0].id, "--dir", W]);
ok("drop 成功", drop.ok);
ok("删完剩 1 条待沉淀", L.pendingLessonCount(W) === 1, String(L.pendingLessonCount(W)));
let dropFail = "";
try {
  run(["lesson", "drop", "L999", "--dir", W]);
} catch (e) {
  dropFail = String(e.stdout ?? "") + String(e.message ?? "");
}
ok("删不存在的报错", /没有 L999/.test(dropFail));

console.log("\n清理：");
fs.rmSync(TMP, { recursive: true, force: true });
ok("临时目录已清理", !fs.existsSync(TMP));

console.log(`\n${fail === 0 ? "全部通过 ✓" : `${fail} 项失败 ✗`}  （${pass} 通过 / ${fail} 失败）`);
process.exit(fail === 0 ? 0 : 1);
