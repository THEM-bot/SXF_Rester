/**
 * 用假的 Obsidian Local REST API 验证「被指正 → 沉淀」整条链路。
 *
 * 为什么要有这个：真机没配 OBSIDIAN_API_KEY 时 selftest-kb 会整段跳过，
 * 而「写进 60-被指正过/」恰恰是最需要验证的一段（写错路径、frontmatter 缺字段、
 * 重复沉淀会把同名笔记覆盖掉……）。这里起一个内存里的假服务端，把 HTTP 契约跑通。
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

/* ---------------- 假 vault ---------------- */
const files = new Map(); // path -> content
const requests = [];

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const rel = decodeURIComponent(url.pathname.replace(/^\/vault\/?/, "")).replace(/\/$/, "");
  requests.push(`${req.method} ${url.pathname}`);
  const send = (status, body, type = "text/plain; charset=utf-8") => {
    res.writeHead(status, { "content-type": type });
    res.end(body);
  };
  const read = () => new Promise((r) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => r(Buffer.concat(chunks).toString("utf8")));
  });

  (async () => {
    const m = req.method;

    if (url.pathname === "/vault/" && m === "GET") {
      const top = new Set([...files.keys()].map((p) => p.split("/")[0]));
      return send(200, JSON.stringify({ files: [...top] }), "application/json");
    }

    // 列目录
    if (m === "GET" && rel && [...files.keys()].some((p) => p.startsWith(`${rel}/`))) {
      const set = new Set();
      for (const p of files.keys()) {
        if (!p.startsWith(`${rel}/`)) continue;
        set.add(p);
      }
      return send(200, JSON.stringify({ files: [...set] }), "application/json");
    }

    if (m === "GET") {
      if (!files.has(rel)) return send(404, "not found");
      return send(200, files.get(rel));
    }

    if (m === "PUT") {
      files.set(rel, await read());
      return send(204, "");
    }

    if (m === "POST" && url.pathname.startsWith("/search")) {
      // 简单全文检索：一份笔记命中就返回一条，line 是关键词所在行
      await read();
      const q = String(url.searchParams.get("query") ?? "").toLowerCase();
      const out = [];
      for (const [p, c] of files.entries()) {
        const lines = String(c).split("\n").filter((l) => l.toLowerCase().includes(q));
        if (lines.length) out.push({ filename: p, score: 1, matches: lines.map((l) => ({ context: l })) });
      }
      return send(200, JSON.stringify(out), "application/json");
    }

    if (m === "POST") {
      const body = await read();
      files.set(rel, (files.get(rel) ?? "") + body);
      return send(204, "");
    }

    if (m === "DELETE") {
      files.delete(rel);
      return send(204, "");
    }

    return send(405, "no");
  })();
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

/* ---------------- 环境 ---------------- */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pmf-lesson-kb-"));
const W = path.join(TMP, "REQ-KB");
fs.mkdirSync(W, { recursive: true });
fs.writeFileSync(
  path.join(W, "req.json"),
  JSON.stringify({ schema: 2, kind: "req", id: "REQ-KB", title: "假知识库验证", stage: "S3_PRD", tasks: [], reviews: [], history: [] }),
  "utf8",
);

process.env.OBSIDIAN_API_KEY = "test-key";
process.env.OBSIDIAN_PROTOCOL = "http";
process.env.OBSIDIAN_HOST = "127.0.0.1";
process.env.OBSIDIAN_PORT = String(port);
process.env.PMF_CONFIG_DIR = path.join(TMP, "cfg");

const L = await import("../tools/lib/lessons.mjs");
const sync = await import("../lib/obsidian/sync.js");
const { runObsidianAction } = await import("../lib/obsidian/run.js");

console.log("记一条被指正（走 obsidian 工具）：");
const r1 = await runObsidianAction({
  action: "lesson",
  dir: W,
  what: "用户说：这个字段不是变更时间，是报价单创建日期",
  wrongKind: "事实错",
  right: "报价单创建日期看报价单，变更时间看变更单",
  check: "只在按创建日期取数的场景成立",
});
ok("工具返回成功", r1.ok === true);
ok("当场写进了知识库（不用等用户说同步）", requests.some((x) => x.includes("60-%E8%A2%AB%E6%8C%87%E6%AD%A3") || decodeURIComponent(x).includes("60-被指正过")), r1.path ?? "");
const corrFiles = [...files.keys()].filter((p) => p.startsWith("需求知识库/60-被指正过/"));
ok("落在 60-被指正过/ 下", corrFiles.length === 1, corrFiles.join(","));
const corrBody = corrFiles[0] ? files.get(corrFiles[0]) : "";
ok("type=纠正", /^type: "?纠正"?$/m.test(corrBody));
ok("wrongKind 进了 frontmatter", /wrongKind: "?事实错"?/m.test(corrBody));
ok("挂了需求链接", corrBody.includes("[[假知识库验证]]"));
ok("四段齐全", ["当时发生了什么", "我错在哪", "正确做法", "怎么判断适用"].every((s) => corrBody.includes(`## ${s}`)));
ok("沉淀后标 synced", L.pendingLessonCount(W) === 0, String(L.pendingLessonCount(W)));

console.log("\n同一条错又被指正一次（不能覆盖旧记录）：");
const beforeLen = corrBody.length;
const r2 = await runObsidianAction({
  action: "lesson",
  dir: W,
  what: "我又把变更时间和报价单创建日期搞混了",
  wrongKind: "事实错",
  right: "两个字段不是一个",
  title: path.basename(corrFiles[0], ".md"),
});
ok("第二次也成功", r2.ok === true);
const corrBody2 = files.get(corrFiles[0]) ?? "";
ok("旧内容还在", corrBody2.includes("报价单创建日期看报价单"));
ok("追加了新一节", corrBody2.length > beforeLen && corrBody2.includes("又被指正一次"));

console.log("\nrecall 优先返回被指正记录：");
files.set("需求知识库/20-经验/踩坑与限制/报价单相关.md", "---\ntype: 经验\n---\n\n报价单创建日期有坑\n");
const rec = await runObsidianAction({ action: "recall", query: "报价单" });
ok("recall 成功", rec.ok === true);
ok("返回里单独标出被指正记录", Array.isArray(rec.corrections) && rec.corrections.length === 1, JSON.stringify(rec.corrections ?? []));
ok("指正排在第一条", String(rec.hits?.[0] ?? "").includes("60-被指正过"), String(rec.hits?.[0] ?? ""));
ok("文本里标了「被指正过」", /被指正过/.test(rec.text ?? ""));

console.log("\nstatus 会提醒还有多少条没沉淀：");
L.addLesson(W, { what: "还有一条没沉淀的", right: "下次先问再写", wrongKind: "判断错" });
const st = await runObsidianAction({ action: "status", dir: W });
ok("status 成功", st.ok === true);
ok("报出未沉淀条数", st.pendingLessons === 1, String(st.pendingLessons));
ok("文本里有提醒", /没沉淀/.test(st.text ?? ""));

console.log("\nsyncWorkspace 会带上被指正反查块：");
const view = { id: "REQ-KB", title: "假知识库验证", kind: "req", stageName: "PRD 起草", progress: "3/9", next: "S4_DEV_REVIEW", stage: "S3_PRD" };
const sw = await sync.syncWorkspace(W, { ...view, dir: W }, {});
ok("sync 成功", sw.ok === true);
// 需求笔记名带编号（REQ-KB 假知识库验证），别按裸标题找
const idx = [...files.keys()].find((p) => p.startsWith("需求知识库/10-需求/") && p.endsWith(".md"));
ok("需求笔记里有被指正反查块", idx ? (files.get(idx) ?? "").includes("这个需求里我被指正过的地方") : false, String(idx ?? ""));

console.log("\n清理：");
server.close();
fs.rmSync(TMP, { recursive: true, force: true });
ok("临时目录已清理", !fs.existsSync(TMP));

console.log(`\n${fail === 0 ? "全部通过 ✓" : `${fail} 项失败 ✗`}  （${pass} 通过 / ${fail} 失败）`);
process.exit(fail === 0 ? 0 : 1);
