window.__ModuleLoader__.load({
	id: "dsh-pm-flow",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");

		/**
		 * dsh-pm-flow —— Client 半（Web UI）
		 *
		 * 本文件是壳子的模块加载器包格式（window.__ModuleLoader__.load），不是 ES 模块：
		 *   · react 由壳子通过工厂的 require 注入，不打进产物
		 *   · 不 import 任何 @deepseek-ai/* 包（profile 里解析不到）
		 *
		 * 三样东西，全是「追加」，绝不替换壳子已有控件：
		 *   ① 左侧活动栏一个图标 → 点开是看板：在跟的需求 → 点进去看阶段与任务
		 *   ② 对话框模型名左边一个不可点的 Rester 标记
		 *   ③ 看板本身可操作：推进/回退阶段、勾任务、加任务、新增需求
		 *
		 * 视觉上照 codex/ 那份独立看板（同一套信息层级、绿色主色、单列卡片），
		 * 中性色改用壳子的 --dsw-alias-* 变量，深浅色主题都不打架。
		 */

		const PANEL_ID = "pm-flow";
		const AGENT_NAME = "Rester";
		const STATE_URL = "/pm-flow/state";
		const ACT_URL = "/pm-flow/act";

		/* ===================== 小工具 ===================== */

		function hMake(type, props, ...children) {
			const flat = [];
			for (const c of children) {
				if (Array.isArray(c)) flat.push(...c);
				else if (c !== null && c !== undefined && c !== false) flat.push(c);
			}
			return react.createElement(type, props ?? null, ...flat);
		}

		/**
		 * 把任意一项变成能渲染的字符串。
		 * gateFailures 的元素是 {type,hint,actual}，openReviews 是 {id,text,owner,status}，
		 * 直接把对象塞给 React 当子节点会抛「Objects are not valid as a React child」，整块面板就白了。
		 */
		function asText(v) {
			if (v === null || v === undefined) return "";
			if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
			if (typeof v === "object") {
				if (typeof v.text === "string") return v.text;
				if (typeof v.hint === "string") return v.actual ? `${v.hint}（${v.actual}）` : v.hint;
				if (typeof v.title === "string") return v.title;
				if (typeof v.message === "string") return v.message;
				if (typeof v.msg === "string") return v.msg;
				try {
					return JSON.stringify(v);
				} catch {
					return String(v);
				}
			}
			return String(v);
		}

		/** 3 或者 [...] 都当成数量 */
		function asCount(v) {
			if (Array.isArray(v)) return v.length;
			return Number.isFinite(v) ? v : 0;
		}

		/** 数组原样、对象取指定键（tasks 是 {current:[...]}） */
		function asList(v, key) {
			if (Array.isArray(v)) return v;
			if (v && typeof v === "object") {
				if (key && Array.isArray(v[key])) return v[key];
				for (const k of Object.keys(v)) if (Array.isArray(v[k])) return v[k];
			}
			return [];
		}

		function shortTime(iso) {
			const d = new Date(iso);
			if (Number.isNaN(d.getTime())) return "";
			const p = (n) => String(n).padStart(2, "0");
			return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
		}

		/* 泳道：三类人。面板上任务和待确认合成一张图，一条道 = 一类人。
		   每类人一个色相 + 一个图标，仿 archify 的泳道染色（产品=绿 / 开发=蓝 / 业务=琥珀）。 */
		const LANES = [
			{ key: "产品", name: "产品", hint: "我自己的活", tone: "p", icon: "●" },
			{ key: "开发", name: "开发", hint: "开发和测试那边的事", tone: "d", icon: "◆" },
			{ key: "业务", name: "业务", hint: "业务和客户那边的事", tone: "b", icon: "▲" },
		];
		const LANE_TONE = { 产品: "p", 开发: "d", 业务: "b" };
		const TASK_STATUS_LABEL = { done: "已完成", doing: "进行中", blocked: "已阻塞", todo: "待处理" };

		function progressParts(text) {
			const [a, b] = String(text || "0/1").split("/").map(Number);
			return { now: Number.isFinite(a) ? a : 0, total: Number.isFinite(b) && b > 0 ? b : 1 };
		}

		/* ===================== 样式 ===================== */

		const CSS = `
.pmf-root{
  --pmf-surface:var(--dsw-alias-bg-layer-1,#fff);
  --pmf-bg:var(--dsw-alias-bg-base,#fafaf9);
  --pmf-text:var(--dsw-alias-label-primary,#202520);
  --pmf-muted:var(--dsw-alias-label-secondary,#626b64);
  --pmf-faint:var(--dsw-alias-label-tertiary,#8a938c);
  --pmf-line:var(--dsw-alias-border-l1,#e1e6e1);
  --pmf-hover:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08));
  --pmf-accent:#276b58;
  --pmf-accent-bg:#e5f3ed;
  --pmf-warn:#8d5616;
  --pmf-warn-bg:#fff4df;
  --pmf-danger:#b42318;
  /* 三条泳道各自的色相：产品=绿（主色）/ 开发=蓝 / 业务=琥珀。
     仿 archify 的做法：每条道有独立的 wash（道体底色）、edge（道名栏）、node（节点描边）。 */
  --pmf-p-wash:#f2f8f5;  --pmf-p-edge:#276b58;  --pmf-p-ink:#1d5344;  --pmf-p-soft:#e5f3ed;
  --pmf-d-wash:#f3f6fb;  --pmf-d-edge:#3f6ea8;  --pmf-d-ink:#2f5687;  --pmf-d-soft:#e7eefa;
  --pmf-b-wash:#fdf7ee;  --pmf-b-edge:#a2722b;  --pmf-b-ink:#84591c;  --pmf-b-soft:#fbf0dd;
  height:100%;overflow:auto;background:var(--pmf-bg);color:var(--pmf-text);
  font-size:14px;line-height:1.5;
  font-family:system-ui,"Microsoft YaHei",-apple-system,"Segoe UI",sans-serif;
}
[data-ds-dark-theme] .pmf-root{--pmf-accent:#91d6b6;--pmf-accent-bg:#1c3e30;--pmf-warn:#efc482;--pmf-warn-bg:#4b3820;--pmf-danger:#fca5a5;
  --pmf-p-wash:#16241f;--pmf-p-edge:#5aa98c;--pmf-p-ink:#9fd9c0;--pmf-p-soft:#1c3e30;
  --pmf-d-wash:#161d27;--pmf-d-edge:#6e9bd1;--pmf-d-ink:#a8c8ec;--pmf-d-soft:#1d2b3d;
  --pmf-b-wash:#241d14;--pmf-b-edge:#c79a52;--pmf-b-ink:#e6c288;--pmf-b-soft:#3a2d1b}
@media(prefers-color-scheme:dark){
  .pmf-root:not([data-ds-dark-theme] *){--pmf-accent:#91d6b6;--pmf-accent-bg:#1c3e30;--pmf-warn:#efc482;--pmf-warn-bg:#4b3820}
}
.pmf-root *{box-sizing:border-box}
.pmf-inner{max-width:800px;margin:0 auto;padding:0 18px 40px}
.pmf-top{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:16px 18px 12px;background:var(--pmf-bg);border-bottom:1px solid var(--pmf-line);margin:0 -18px 16px}
.pmf-eyebrow{font-size:10px;font-weight:700;letter-spacing:.08em;color:var(--pmf-accent);text-transform:uppercase}
.pmf-top h1{margin:1px 0 0;font-size:19px;line-height:1.3;font-weight:650}
.pmf-refresh{flex:none;width:36px;height:36px;font-size:20px;line-height:1;border-radius:6px;cursor:pointer;
  border:1px solid var(--pmf-line);background:var(--pmf-surface);color:inherit}
.pmf-refresh:hover:not(:disabled){border-color:var(--pmf-accent);color:var(--pmf-accent)}
.pmf-refresh:disabled{opacity:.5;cursor:wait}
.pmf-sec{display:flex;align-items:center;gap:8px;margin:0 0 10px}
.pmf-sec h2{margin:0;font-size:15px;font-weight:650}
.pmf-count{font-size:12px;color:var(--pmf-muted)}
.pmf-list{display:grid;gap:7px}
.pmf-proj{width:100%;text-align:left;cursor:pointer;border:1px solid var(--pmf-line);border-radius:6px;
  background:var(--pmf-surface);padding:12px;color:inherit;font:inherit}
.pmf-proj:hover{border-color:var(--pmf-accent);background:var(--pmf-accent-bg)}
.pmf-proj-title{display:block;font-weight:650;overflow-wrap:anywhere}
.pmf-proj-meta{display:block;margin-top:5px;font-size:12px;color:var(--pmf-muted)}
.pmf-notice{margin:10px 0;font-size:12px;color:var(--pmf-muted)}
.pmf-notice.ok{color:var(--pmf-accent)}
.pmf-notice.bad{color:var(--pmf-danger)}
.pmf-empty{padding:26px 8px;text-align:center;font-size:13px;line-height:1.8;color:var(--pmf-muted)}
.pmf-back{border:0;background:none;color:var(--pmf-accent);padding:4px 0;min-height:34px;cursor:pointer;font:inherit;font-size:13px}
.pmf-back:hover{text-decoration:underline}
.pmf-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin:6px 0 0}
.pmf-head h2{margin:0;font-size:17px;line-height:1.35;font-weight:650;overflow-wrap:anywhere}
.pmf-head-id{margin-top:3px;font-size:12px;color:var(--pmf-muted);font-family:ui-monospace,Consolas,monospace}
.pmf-badge-stage{flex:none;border-radius:4px;padding:3px 8px;background:var(--pmf-accent-bg);color:var(--pmf-accent);font-size:12px;font-weight:600}
.pmf-progress{height:5px;border-radius:5px;background:var(--pmf-line);margin:13px 0 6px;overflow:hidden}
.pmf-progress span{display:block;height:100%;border-radius:5px;background:var(--pmf-accent);transition:width .25s ease}
.pmf-progress-label{font-size:12px;color:var(--pmf-muted)}
.pmf-block{margin-top:22px}
.pmf-block>h3{margin:0 0 9px;font-size:14px;font-weight:650}
.pmf-stages{display:flex;flex-wrap:wrap;gap:6px}
.pmf-stage{cursor:pointer;font:inherit;font-size:12px;line-height:1.35;min-height:30px;padding:5px 10px;
  border:1px solid var(--pmf-line);border-radius:6px;background:var(--pmf-surface);color:inherit}
.pmf-stage:hover{border-color:var(--pmf-accent)}
.pmf-stage[aria-pressed=true]{background:var(--pmf-accent-bg);border-color:var(--pmf-accent);color:var(--pmf-accent);font-weight:700}
.pmf-stage.done{border-style:solid}
.pmf-stage.done::after{content:" ✓";color:var(--pmf-accent);font-weight:700}
.pmf-goal{margin-top:10px;font-size:12.5px;line-height:1.65;color:var(--pmf-muted)}
.pmf-warn{margin-top:10px;padding:9px 11px;border-radius:6px;background:var(--pmf-warn-bg);color:var(--pmf-warn);font-size:12.5px;line-height:1.6}
.pmf-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
.pmf-btn{cursor:pointer;font:inherit;font-size:13px;padding:8px 13px;border-radius:6px;
  border:1px solid var(--pmf-line);background:var(--pmf-surface);color:inherit}
.pmf-btn:hover:not(:disabled){border-color:var(--pmf-accent);color:var(--pmf-accent)}
.pmf-btn.primary{border-color:var(--pmf-accent);background:var(--pmf-accent-bg);color:var(--pmf-accent);font-weight:650}
.pmf-btn:disabled{opacity:.55;cursor:wait}
.pmf-swim-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap}
.pmf-swim-head>h3{margin:0}
.pmf-swim-sub{margin-top:3px;font-size:11.5px;color:var(--pmf-muted)}
.pmf-swim-filter{display:flex;gap:6px;flex-wrap:wrap}
.pmf-chip{font:inherit;font-size:11.5px;line-height:1.5;padding:3px 9px;border-radius:99px;border:1px solid var(--pmf-line);background:transparent;color:var(--pmf-muted);cursor:pointer}
.pmf-chip:hover{border-color:var(--pmf-accent);color:var(--pmf-accent)}
.pmf-chip.on{border-color:var(--pmf-accent);color:var(--pmf-accent);background:var(--pmf-accent-bg);font-weight:600}

/* ---- 泳道图：一人一条横道，左边道名、中间流程线、节点一左一右挂在线上 ---- */
.pmf-swim{margin-top:12px;border:1px solid var(--pmf-line);border-radius:12px;background:var(--pmf-surface);overflow:hidden}
.pmf-lane{display:grid;grid-template-columns:96px minmax(0,1fr);border-bottom:1px solid var(--pmf-line);align-items:start}
.pmf-lane:last-child{border-bottom:0}
/* 每条道一个色相：道名栏用 edge 色实底，道体用 wash 浅底 —— 一眼能分清「这条是谁的」 */
.pmf-lane.lane-p{--lane-edge:var(--pmf-p-edge);--lane-wash:var(--pmf-p-wash);--lane-ink:var(--pmf-p-ink);--lane-soft:var(--pmf-p-soft)}
.pmf-lane.lane-d{--lane-edge:var(--pmf-d-edge);--lane-wash:var(--pmf-d-wash);--lane-ink:var(--pmf-d-ink);--lane-soft:var(--pmf-d-soft)}
.pmf-lane.lane-b{--lane-edge:var(--pmf-b-edge);--lane-wash:var(--pmf-b-wash);--lane-ink:var(--pmf-b-ink);--lane-soft:var(--pmf-b-soft)}
/* 道名栏：只占行首一小块（align-self:start + 圆角），横排名字，不拉成整列色块 */
.pmf-lane-head{align-self:start;display:flex;flex-direction:row;align-items:baseline;gap:6px;flex-wrap:wrap;
  margin:10px 0 10px 10px;padding:7px 10px;border-radius:8px;
  background:var(--lane-edge)}
.pmf-lane-title{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.pmf-lane-name{font-size:13.5px;font-weight:700;color:#fff;white-space:nowrap;letter-spacing:.02em}
.pmf-lane-icon{font-size:11px;color:rgba(255,255,255,.85);line-height:1}
.pmf-lane-tag{font-size:10px;line-height:14px;padding:0 4px;border-radius:3px;background:rgba(255,255,255,.9);color:var(--lane-edge);font-weight:700}
.pmf-lane-count{font-size:11px;color:rgba(255,255,255,.82);font-variant-numeric:tabular-nums}
.pmf-lane-body{position:relative;display:grid;grid-template-columns:1fr 1fr;gap:9px 44px;padding:14px 18px;min-width:0;
  background:var(--lane-wash)}
/* 中间那条竖线 = 流程线，节点一左一右挂在它上面 */
.pmf-lane-body::before{content:"";position:absolute;top:14px;bottom:14px;left:50%;width:2px;
  transform:translateX(-1px);background:var(--lane-edge);opacity:.28;border-radius:2px}
.pmf-node-col{list-style:none;margin:0;padding:0;display:grid;gap:10px;align-content:start;min-width:0}
.pmf-node{position:relative;border:1px solid var(--lane-edge);border-left-width:3px;border-radius:8px;
  background:var(--pmf-surface);padding:8px 10px;box-shadow:0 1px 2px rgba(16,24,40,.05)}
/* 节点到流程线的连接短线 */
.pmf-node::after{content:"";position:absolute;top:20px;width:22px;height:2px;background:var(--lane-edge);opacity:.35}
.pmf-node-col.a .pmf-node::after{right:-22px}
.pmf-node-col.b .pmf-node::after{left:-22px}
.pmf-node-line{display:flex;align-items:flex-start;gap:8px;cursor:pointer}
.pmf-node-line input{width:15px;height:15px;flex:none;margin:1px 0;accent-color:var(--lane-edge);cursor:pointer}
.pmf-node .pmf-row-text{min-width:0;flex:1}
.pmf-node-title{display:block;font-size:12.5px;line-height:1.45;overflow-wrap:anywhere;color:var(--pmf-text)}
.pmf-node-meta{display:block;margin-top:3px;font-size:11.5px;color:var(--lane-ink)}
.pmf-node.done{border-left-color:var(--pmf-line);background:transparent;box-shadow:none;opacity:.7}
.pmf-node.done .pmf-node-title{text-decoration:line-through;color:var(--pmf-muted)}
.pmf-node.done .pmf-node-meta{color:var(--pmf-faint)}
.pmf-lane-empty{grid-column:1/-1;align-self:center;justify-self:center;padding:14px 4px;font-size:12px;
  color:var(--lane-ink);opacity:.6;text-align:center}
.pmf-lane-body.empty{place-items:center;min-height:60px}
.pmf-tag-q{display:inline-block;margin-left:6px;padding:0 5px;border-radius:4px;font-size:10.5px;line-height:15px;
  color:var(--pmf-b-ink);background:var(--pmf-b-soft);vertical-align:1px;font-weight:600}
@media (max-width:560px){
  .pmf-lane{grid-template-columns:70px minmax(0,1fr)}
  .pmf-lane-body{grid-template-columns:1fr;gap:9px}
  .pmf-lane-body::before{display:none}
  .pmf-node::after{display:none}
}
.pmf-rows{list-style:none;margin:0;padding:0}
.pmf-rows>li{padding:9px 0;border-bottom:1px solid var(--pmf-line);overflow-wrap:anywhere}
.pmf-rows>li:last-child{border-bottom:0}
.pmf-row{display:flex;align-items:flex-start;gap:11px;cursor:pointer}
.pmf-row input{width:17px;height:17px;flex:none;margin:2px 0;accent-color:var(--pmf-accent);cursor:pointer}
.pmf-row-text{min-width:0;flex:1}
.pmf-row-title{display:block;line-height:1.45}
.pmf-row.done .pmf-row-title{color:var(--pmf-muted);text-decoration:line-through}
.pmf-row-meta{display:block;margin-top:3px;font-size:12px;color:var(--pmf-muted)}
.pmf-note{font-size:12px;color:var(--pmf-muted);line-height:1.7}
.pmf-form{display:grid;gap:9px;margin-top:10px}
/* 只有「标签在上、输入框在下」的字段用 grid；
   单选行必须横着排，否则圆圈和文字会被拆成上下两行 */
.pmf-form label.pmf-inline-field{display:grid;gap:4px;font-size:12px;color:var(--pmf-muted)}
.pmf-form input:not([type=radio]):not([type=checkbox]){width:100%;min-height:34px;padding:6px 9px;border-radius:5px;font:inherit;font-size:13px;
  border:1px solid var(--pmf-line);background:var(--pmf-surface);color:var(--pmf-text)}
.pmf-form input:focus-visible,.pmf-btn:focus-visible,.pmf-stage:focus-visible,.pmf-proj:focus-visible,.pmf-back:focus-visible,.pmf-seg input:focus-visible{
  outline:2px solid var(--pmf-accent);outline-offset:2px}
.pmf-form button{justify-self:start}
/* 分段选择器：三选一横排一行，文字在圆圈右边 */
.pmf-seg{display:flex;flex-wrap:wrap;gap:6px}
.pmf-seg-item{display:inline-flex;flex-direction:row;align-items:center;gap:7px;min-height:32px;padding:5px 12px 5px 9px;
  border:1px solid var(--pmf-line);border-radius:99px;background:var(--pmf-surface);color:var(--pmf-text);
  font-size:13px;line-height:1.2;cursor:pointer;white-space:nowrap}
.pmf-seg-item:hover{border-color:var(--pmf-accent)}
.pmf-seg-item input[type=radio]{width:15px;height:15px;margin:0;flex:0 0 auto;accent-color:var(--pmf-accent);cursor:pointer}
.pmf-seg-item span{display:inline;line-height:1.2}
.pmf-seg-item:has(input:checked){border-color:var(--pmf-accent);background:var(--pmf-accent-bg);color:var(--pmf-accent);font-weight:600}
.pmf-hint{margin:2px 0 0;font-size:11.5px;line-height:1.6;color:var(--pmf-muted)}
.pmf-inline-label{font-size:12px;color:var(--pmf-muted)}
.pmf-details{margin:12px 0}
.pmf-details>summary{cursor:pointer;color:var(--pmf-accent);font-size:13px;min-height:32px;line-height:32px;list-style:none}
.pmf-details>summary::-webkit-details-marker{display:none}
.pmf-details>summary::before{content:"＋ ";font-weight:700}
.pmf-details[open]>summary::before{content:"− "}
.pmf-radio{display:flex;align-items:center;gap:8px;min-height:32px;font-size:13px;color:var(--pmf-text)}
.pmf-radio span{line-height:1.4}
.pmf-radio input{width:15px;height:15px;margin:0;flex:0 0 auto;accent-color:var(--pmf-accent)}
.pmf-fieldset{border:0;margin:0;padding:0;min-width:0}
.pmf-fieldset legend{padding:0;font-size:12px;color:var(--pmf-muted)}
.pmf-quiet{margin-top:26px;padding-top:14px;border-top:1px solid var(--pmf-line)}
.pmf-quiet .pmf-block{margin-top:16px}
.pmf-quiet .pmf-block>h3{font-size:12.5px;color:var(--pmf-muted);font-weight:600}
.pmf-lessons .pmf-rows>li{padding:8px 0}
.pmf-kind{display:inline-block;margin-right:6px;padding:0 5px;border-radius:4px;font-size:10.5px;line-height:15px;
  color:var(--pmf-accent);background:var(--pmf-accent-bg);vertical-align:1px}
.pmf-chips{display:flex;flex-wrap:wrap;gap:6px}
.pmf-chip{font-size:11.5px;line-height:1.5;padding:3px 8px;border-radius:99px;border:1px solid var(--pmf-line);color:var(--pmf-muted)}
.pmf-chip.warn{border-color:var(--pmf-warn);color:var(--pmf-warn);background:var(--pmf-warn-bg)}
.pmf-link{display:inline-block;margin-top:8px;font-size:12px;color:var(--pmf-accent);text-decoration:none}
.pmf-link:hover{text-decoration:underline}
.pmf-badge{display:inline-flex;align-items:center;gap:5px;margin-right:6px;padding:1px 7px 1px 6px;border-radius:99px;
  border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.3));background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.1));
  color:var(--dsw-alias-label-secondary,inherit);font-size:11px;line-height:16px;font-weight:500;white-space:nowrap;user-select:none;pointer-events:none}
.pmf-badge-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-success-primary,#2f9e44);
  box-shadow:0 0 0 2px rgba(47,158,68,.18)}
`;

		function Style() {
			return hMake("style", { "data-dsh-part": "pm-flow-style" }, CSS);
		}

		/* ===================== 数据 ===================== */

		function useBoard() {
			const [rows, setRows] = react.useState(null);
			const [sel, setSel] = react.useState("");
			const [detail, setDetail] = react.useState(null);
			const [viewed, setViewed] = react.useState("");
			const [laneFilter, setLaneFilter] = react.useState("");
			// 加事物的表单默认收起，展开状态提到这里，改完一条不会被重渲染关掉
			const [addOpen, setAddOpen] = react.useState(false);
			const [err, setErr] = react.useState("");
			const [busy, setBusy] = react.useState(false);
			const [notice, setNotice] = react.useState("");
			const [noticeKind, setNoticeKind] = react.useState("");
			const [nonce, setNonce] = react.useState(0);

			const say = react.useCallback((text, kind) => {
				setNotice(text || "");
				setNoticeKind(kind || "");
			}, []);

			const loadBoard = react.useCallback(() => {
				setBusy(true);
				return fetch(STATE_URL, { cache: "no-store" })
					.then((r) => r.json())
					.then((d) => {
						if (!d?.ok) throw new Error(d?.error || "看板读取失败");
						setErr("");
						setRows(d.projects ?? []);
					})
					.catch((e) => setErr(String(e?.message ?? e)))
					.finally(() => setBusy(false));
			}, []);

			react.useEffect(() => {
				loadBoard();
			}, [loadBoard, nonce]);

			const openProject = react.useCallback((dir) => {
				setSel(dir);
				setViewed("");
				setLaneFilter("");
				setDetail(null);
				say("");
				fetch(STATE_URL + "?panel=" + encodeURIComponent(dir), { cache: "no-store" })
					.then((r) => r.json())
					.then((d) => {
						if (!d?.ok) throw new Error(d?.error || "读取失败");
						// 路由把 status 的 json 原样透出来：{ok, result, mermaid, ...}
						setDetail({ ...d, ...(d.result || {}) });
					})
					.catch((e) => setDetail({ ok: false, error: String(e?.message ?? e), dir }));
			}, [say]);

			const backToBoard = react.useCallback(() => {
				setSel("");
				setViewed("");
				setDetail(null);
				say("");
			}, [say]);

			/** 面板上的写操作：宿主会补 --by user，模型下次读状态就知道「这是人点的」 */
			const act = react.useCallback(
				(op, payload) => {
					if (!sel) return Promise.resolve();
					setBusy(true);
					say("");
					return fetch(ACT_URL, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ op, dir: sel, ...(payload || {}) }),
					})
						.then((r) => r.json())
						.then((d) => {
							if (!d?.ok) {
								say(d?.error || "没成功", "bad");
								return;
							}
							say("已保存", "ok");
							// 合并而不是整块替换：宿主返回的 state 万一少了 allTasks/lessons，
							// 直接覆盖会让泳道整块清空（勾一个任务，别的任务和待确认全没了）。
							if (d.state) {
								setDetail((prev) => {
									const merged = { ...(prev || {}), ...d.state, ok: true };
									if (!Array.isArray(merged.allTasks) || !merged.allTasks.length) {
										merged.allTasks = prev?.allTasks ?? [];
									}
									if (!Array.isArray(merged.lessons) || !merged.lessons.length) {
										merged.lessons = prev?.lessons ?? [];
									}
									if (!Array.isArray(merged.stages) || !merged.stages.length) {
										merged.stages = prev?.stages ?? [];
									}
									return merged;
								});
							}
							setNonce((n) => n + 1);
						})
						.catch((e) => say(String(e?.message ?? e), "bad"))
						.finally(() => setBusy(false));
				},
				[sel, say],
			);

			const create = react.useCallback(
				(title, kind) => {
					setBusy(true);
					say("");
					return fetch(ACT_URL, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ op: "create", title, kind }),
					})
						.then((r) => r.json())
						.then((d) => {
							if (!d?.ok) throw new Error(d?.error || "创建失败");
							say(`已创建 ${d.id} · ${d.title}`, "ok");
							setNonce((n) => n + 1);
							return d;
						})
						.catch((e) => {
							say(String(e?.message ?? e), "bad");
							throw e;
						})
						.finally(() => setBusy(false));
				},
				[say],
			);

			// 只有一个需求时自动进去，省一次点击
			react.useEffect(() => {
				if (sel || !rows) return;
				if (rows.length === 1) openProject(rows[0].dir);
			}, [rows, sel, openProject]);

			return {
				rows, sel, detail, viewed, setViewed, laneFilter, setLaneFilter, addOpen, setAddOpen, err, busy, notice, noticeKind,
				openProject, backToBoard, act, create, reload: () => setNonce((n) => n + 1),
			};
		}

		/* ===================== 看板列表 ===================== */

		function Overview(props) {
			const h = hMake;
			const s = props;

			const createForm = h(
				"details",
				{ className: "pmf-details" },
				h("summary", null, "新增需求"),
				h(
					"form",
					{
						className: "pmf-form",
						onSubmit: (e) => {
							e.preventDefault();
							const form = e.currentTarget;
							const title = form.elements.title.value.trim();
							if (!title) return;
							const kind = form.elements.kind.value || "req";
							s.onCreate(title, kind).then(
								() => form.reset(),
								() => {},
							);
						},
					},
					h("label", { className: "pmf-inline-field" }, "需求名称", h("input", { name: "title", type: "text", maxLength: 200, required: true, placeholder: "一句话说清要改什么" })),
					h(
						"fieldset",
						{ className: "pmf-fieldset" },
						h("legend", null, "需求类型"),
						h(
							"div",
							{ className: "pmf-seg" },
							h(
								"label",
								{ className: "pmf-seg-item" },
								h("input", { type: "radio", name: "kind", value: "req", defaultChecked: true }),
								h("span", null, "小需求 / 现有系统迭代"),
							),
							h(
								"label",
								{ className: "pmf-seg-item" },
								h("input", { type: "radio", name: "kind", value: "project" }),
								h("span", null, "大需求 / 需要立项"),
							),
						),
					),
					h("button", { className: "pmf-btn", type: "submit", disabled: s.busy }, s.busy ? "创建中…" : "创建需求"),
				),
			);

			const list = s.rows === null
				? h("div", { className: "pmf-empty" }, "正在读取…")
				: s.rows.length
					? h(
							"div",
							{ className: "pmf-list" },
							s.rows.map((p) =>
								h(
									"button",
									{ key: p.dir, type: "button", className: "pmf-proj", onClick: () => s.onOpen(p.dir), title: p.dir },
									h("span", { className: "pmf-proj-title" }, asText(p.title) || asText(p.id)),
									h("span", { className: "pmf-proj-meta" }, `${asText(p.stageName) || "未开始"} ${asText(p.progress) || ""}`),
									h(
										"span",
										{ className: "pmf-proj-meta" },
										`任务 ${asCount(p.tasksDone)}/${asCount(p.tasksTotal)} · 待确认 ${asCount(p.waitingTotal)} · 评审问题 ${asCount(p.openReviews)}`,
									),
								),
							),
						)
					: h(
							"div",
							{ className: "pmf-empty" },
							s.err ? s.err : h("span", null, "暂无正在跟进的需求。", h("br"), "在需求父目录下新建一个文件夹、把材料放进去，然后说「这个需求开始走流程」。"),
						);

			return h(
				"div",
				null,
				h("div", { className: "pmf-sec" }, h("h2", null, "在跟进"), h("span", { className: "pmf-count" }, String(s.rows?.length ?? 0))),
				createForm,
				s.notice ? h("div", { className: "pmf-notice " + (s.noticeKind || "") }, s.notice) : null,
				list,
			);
		}

		/* ===================== 单个需求 ===================== */

		function DetailView(props) {
			const h = hMake;
			const s = props;
			const d = s.data;

			if (!d) return h("div", { className: "pmf-empty" }, "正在读取需求…");
			if (d.ok === false) {
				return h(
					"div",
					null,
					h("button", { type: "button", className: "pmf-back", onClick: s.onBack }, "← 返回全部需求"),
					h("div", { className: "pmf-empty" }, "读不到这个工作区：", h("br"), asText(d.error)),
				);
			}

			const stages = Array.isArray(d.stages) ? d.stages : [];
			const currentKey = asText(d.stage);
			const viewed = s.viewed && stages.some((x) => x.key === s.viewed) ? s.viewed : currentKey;
			const viewedStage = stages.find((x) => x.key === viewed) || null;
			const currentIndex = stages.findIndex((x) => x.key === currentKey);
			const viewedIndex = stages.findIndex((x) => x.key === viewed);

			const { now, total } = progressParts(d.progress);
			const pct = Math.min(100, Math.max(0, (now / total) * 100));

			const allTasks = Array.isArray(d.allTasks) ? d.allTasks : [];
			const stageTasks = allTasks.filter((t) => asText(t.stage) === viewed);
			const gateFailures = asList(d.gateFailures);
			const openReviews = asList(d.openReviews);
			const blockers = asList(d.blockers);

			const laneFilter = s.laneFilter || "";
			const act = s.act;
			const markTask = (task, done) => act(done ? "task-done" : "task-reopen", { id: task.id });

			const head = h(
				"div",
				null,
				h(
					"div",
					{ className: "pmf-head" },
					h("div", null, h("h2", null, asText(d.title) || "这个需求")),
					h("span", { className: "pmf-badge-stage" }, asText(d.stageName) || "未开始"),
				),
				h("div", { className: "pmf-progress", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": total, "aria-valuenow": now }, h("span", { style: { width: pct + "%" } })),
				h("div", { className: "pmf-progress-label" }, `阶段 ${now}/${total}`),
			);

			const stageBlock = h(
				"div",
				{ className: "pmf-block" },
				h("h3", null, "阶段"),
				h(
					"div",
					{ className: "pmf-stages" },
					stages.map((st) =>
						h(
							"button",
							{
								key: st.key,
								type: "button",
								className: "pmf-stage" + (st.key === currentKey ? " done" : ""),
								"aria-pressed": st.key === viewed ? "true" : "false",
								onClick: () => s.setViewed(st.key),
							},
							asText(st.name),
						),
					),
				),
				viewedStage?.goal ? h("p", { className: "pmf-goal" }, asText(viewedStage.goal)) : null,
				gateFailures.length
					? gateFailures.map((g, i) => h("div", { key: i, className: "pmf-warn" }, asText(g)))
					: null,
			);

			const actions = h(
				"div",
				{ className: "pmf-actions" },
				viewedIndex > 0
					? h("button", { type: "button", className: "pmf-btn", disabled: s.busy, onClick: () => act("back", { target: stages[viewedIndex - 1].key, reason: "看板手退回上一阶段" }) }, "返回上一阶段")
					: null,
				d.next
					? h("button", { type: "button", className: "pmf-btn primary", disabled: s.busy, onClick: () => act("advance") }, "进入下一阶段")
					: null,
			);

			/* ===== 泳道：任务与待确认合成一张图，按「产品 / 开发 / 业务」分三条道 =====
			   一条道 = 一类人。任务归它的负责人，待确认归要回答的那个角色。
			   勾掉一条 = 这事了了（任务 task-done / 评审问题 review-close）。
			   顶部的人名 chip 是筛选：点谁只看谁的事。 */
			const lName = (v) => asText(v).trim();
			const laneOf = (role, who) => {
				const r = lName(role);
				if (LANES.some((x) => x.key === r)) return r;
				const w = lName(who);
				if (!w || w === "我" || w === "产品") return "产品";
				if (/业务|销售|售前|商务|财务|采购|客户|交付|售后|主管|领导/.test(w)) return "业务";
				if (/开发|研发|测试|评审|架构|前端|后端|DBA|运维/.test(w)) return "开发";
				return "开发";
			};
			const roleFromNote = (note) => {
				const m = /角色\s*[:：]\s*(\S+)/.exec(lName(note));
				return m ? m[1] : "";
			};
			const swimRows = [].concat(
				stageTasks.map((t) => {
					const role = roleFromNote(t.note) || "";
					return {
						key: "t-" + asText(t.id),
						id: asText(t.id),
						kind: "task",
						text: asText(t.title) || "（没写任务内容）",
						who: lName(t.who) || "我",
						role: laneOf(role, t.who),
						done: t.status === "done",
						status: asText(t.status),
					};
				}),
				openReviews.map((r) => {
					const role = roleFromNote(r.note) || "";
					const who = lName(r.deferredTo || r.to || r.owner) || "";
					return {
						key: "r-" + asText(r.id),
						id: "#" + asText(r.id),
						kind: "review",
						text: asText(r.text) || asText(r.question) || "（没有写问题内容）",
						who: who || "未指定",
						role: laneOf(role, who),
						done: false,
						status: "open",
					};
				}),
			);
			const swimShown = laneFilter ? swimRows.filter((r) => r.role === laneFilter) : swimRows;

			/* 节点条：一条泳道里的一件事。任务和待确认长一个样，只靠左上角的小标签区分。 */
			const tickRow = (r) =>
				h(
					"li",
					{ key: r.key, className: "pmf-node" + (r.done ? " done" : "") },
					h(
						"label",
						{ className: "pmf-node-line" },
						h("input", {
							type: "checkbox",
							checked: r.done,
							disabled: s.busy,
							"aria-label": `${r.text}，标记为${r.done ? "未完成" : "已完成"}`,
							onChange: () =>
								r.kind === "review" ? act("review-close", { id: r.id.replace("#", "") }) : act(r.done ? "task-reopen" : "task-done", { id: r.id }),
						}),
						h(
							"span",
							{ className: "pmf-row-text" },
							h(
								"span",
								{ className: "pmf-row-title" },
								r.text,
								r.kind === "review" ? h("span", { className: "pmf-tag-q" }, "待确认") : null,
							),
							h(
								"span",
								{ className: "pmf-row-meta" },
								`${r.who}${r.kind === "task" ? " · " + (TASK_STATUS_LABEL[r.status] || "待处理") : " · 等回答"}`,
							),
						),
					),
				);

			const swimBlock = h(
				"div",
				{ className: "pmf-block" },
				h(
					"div",
					{ className: "pmf-swim-head" },
					h("h3", null, "任务与待确认"),
					h(
						"div",
						{ className: "pmf-swim-filter" },
						h(
							"button",
							{ type: "button", className: "pmf-chip" + (!laneFilter ? " on" : ""), onClick: () => s.setLaneFilter("") },
							`全部 ${swimRows.length}`,
						),
						LANES.map((l) =>
							h(
								"button",
								{
									key: l.key,
									type: "button",
									className: "pmf-chip" + (laneFilter === l.key ? " on" : ""),
									onClick: () => s.setLaneFilter(laneFilter === l.key ? "" : l.key),
								},
								`${l.name} ${swimRows.filter((r) => r.role === l.key).length}`,
							),
						),
					),
				),
				h(
					"div",
					{ className: "pmf-swim" },
					LANES.map((l) => {
						const rows = swimShown.filter((r) => r.role === l.key);
						const isMe = l.key === "产品";
						// 一条道里排两列，节点像流程图那样一左一右挂着，不堆成一长条
						const colA = [];
						const colB = [];
						rows.forEach((r, i) => (i % 2 ? colB : colA).push(r));
						const col = (items, side) =>
							items.length
								? h("ul", { className: "pmf-node-col " + side }, items.map(tickRow))
								: null;
						return h(
							"div",
							{ key: l.key, className: `pmf-lane lane-${l.tone}` + (isMe ? " me" : "") },
							h(
								"div",
								{ className: "pmf-lane-head" },
								h(
									"span",
									{ className: "pmf-lane-title" },
									h("span", { "aria-hidden": "true", className: "pmf-lane-icon" }, l.icon),
									h("span", { className: "pmf-lane-name" }, l.name),
									isMe ? h("span", { className: "pmf-lane-tag" }, "我") : null,
								),
								h("span", { className: "pmf-lane-count" }, `${rows.length} 件`),
							),
							// 空态放进道体里，别掉到道名下面去
							rows.length
								? h("div", { className: "pmf-lane-body" }, col(colA, "a"), col(colB, "b"))
								: h("div", { className: "pmf-lane-body empty" }, h("div", { className: "pmf-lane-empty" }, l.hint)),
						);
					}),
				),
				h(
					"details",
					{ className: "pmf-details", open: Boolean(s.addOpen) },
					h("summary", { onClick: () => s.setAddOpen(!s.addOpen) }, "＋ 加一件事（任务 / 待确认）"),
					h(
						"form",
						{
							className: "pmf-form",
							onSubmit: (e) => {
								e.preventDefault();
								const form = e.currentTarget;
								const kind = form.elements.kind.value === "review" ? "review" : "task";
								const role = form.elements.role.value || (kind === "review" ? "业务" : "产品");
								const who = form.elements.who.value.trim();
								const text = form.elements.text.value.trim();
								if (!text) {
									s.setNotice(kind === "review" ? "要写清要确认什么。" : "要写清这件事做什么。", "bad");
									return;
								}
								if (!who) {
									s.setNotice("要写清具体找谁（人名）。", "bad");
									return;
								}
								if (role !== "产品" && (who === "我" || who === "产品")) {
									s.setNotice(`这条挂在「${role}」道上，得写清${role}那边的具体人名。`, "bad");
									return;
								}
								const payload = { who, role };
								const done =
									kind === "review"
										? act("review-add", { text, ...payload })
										: act("task-add", { title: text, stage: viewed, ...payload });
								done.then(
									() => form.reset(),
									() => {},
								);
							},
						},
						// ① 先选这件事归谁：三选一
						h(
							"fieldset",
							{ className: "pmf-fieldset" },
							h("legend", null, "① 这件事归谁"),
							h(
								"div",
								{ className: "pmf-seg" },
								LANES.map((l) =>
									h(
										"label",
										{ key: l.key, className: "pmf-seg-item" },
										h("input", { type: "radio", name: "role", value: l.key, defaultChecked: l.key === "产品" }),
										h("span", null, l.name + (l.key === "产品" ? "（我）" : "")),
									),
								),
							),
						),
						// ② 再写清找谁：产品道默认「我」，另外两条必须是人名
						h(
							"label",
							{ className: "pmf-inline-field" },
							h("span", { className: "pmf-inline-label" }, "② 具体找谁"),
							h("input", { name: "who", type: "text", maxLength: 80, required: true, defaultValue: "我", placeholder: "马兰 / 覃开源 / 姜韬" }),
						),
						// ③ 内容
						h(
							"label",
							{ className: "pmf-inline-field" },
							h("span", { className: "pmf-inline-label" }, "③ 内容"),
							h("input", { name: "text", type: "text", maxLength: 500, required: true, placeholder: "要做的具体动作，或要确认的问题" }),
						),
						h(
							"fieldset",
							{ className: "pmf-fieldset" },
							h("legend", null, "类型"),
							h(
								"div",
								{ className: "pmf-seg" },
								h(
									"label",
									{ className: "pmf-seg-item" },
									h("input", { type: "radio", name: "kind", value: "task", defaultChecked: true }),
									h("span", null, "任务"),
								),
								h(
									"label",
									{ className: "pmf-seg-item" },
									h("input", { type: "radio", name: "kind", value: "review" }),
									h("span", null, "待确认"),
								),
							),
						),
						h("button", { className: "pmf-btn primary", type: "submit", disabled: s.busy }, "加到泳道里"),
						h(
							"p",
							{ className: "pmf-hint" },
							"也可以直接在对话里说「这事得找业务马兰确认」，由 AI 建。",
						),
					),
				),
			);

			const blockerBlock = blockers.length
				? h(
						"div",
						{ className: "pmf-block" },
						h("h3", null, "卡点"),
						h("ul", { className: "pmf-rows" }, blockers.map((b, i) => h("li", { key: i }, asText(b)))),
					)
				: null;

			/* ---- 以下是我这边多出来的几块，样式压得很轻，排在最后 ---- */
			const changes = d.changes;
			const changesBlock = changes?.total
				? h(
						"div",
						{ className: "pmf-block" },
						h("h3", null, `你上次查看之后有 ${asCount(changes.total)} 条改动${asCount(changes.byUser) ? `（其中 ${asCount(changes.byUser)} 条是手动改的）` : ""}`),
						h(
							"ul",
							{ className: "pmf-rows" },
							(asList(changes.items) || []).slice(-6).map((c, i) =>
								h(
									"li",
									{ key: i },
									h("span", { className: "pmf-row-title" }, `${c.by === "user" ? "你" : "AI"} ${asText(c.action)}${c.note ? " · " + asText(c.note) : ""}`),
									h("span", { className: "pmf-row-meta" }, shortTime(c.at)),
								),
							),
						),
						h("div", { className: "pmf-actions" }, h("button", { type: "button", className: "pmf-btn", disabled: s.busy, onClick: () => act("ack") }, "我已知晓")),
					)
				: null;

			/* ---- 被指正记录：AI 记得你纠正过它什么。放最后，压得很轻 ---- */
			const lessons = Array.isArray(d.lessons) ? d.lessons : [];
			const lessonsBlock = lessons.length
				? h(
						"div",
						{ className: "pmf-block pmf-lessons" },
						h(
							"div",
							{ className: "pmf-sec" },
							h("h3", null, "被指正过的地方"),
							h("span", { className: "pmf-count" }, String(lessons.length)),
						),
						h(
							"ul",
							{ className: "pmf-rows" },
							lessons.slice(-6).reverse().map((it) =>
								h(
									"li",
									{ key: asText(it.id) },
									h(
										"span",
										{ className: "pmf-row-title" },
										h("span", { className: "pmf-kind" }, asText(it.wrongKind) || "判断错"),
										asText(it.what),
										it.status === "pending"
											? h("span", { className: "pmf-tag-q" }, "未沉淀")
											: null,
									),
									h("span", { className: "pmf-row-meta" }, `→ ${asText(it.right)}`),
								),
							),
						),
						h(
							"p",
							{ className: "pmf-hint" },
							"这些是你在对话里纠正过我的地方，已经记进知识库（没连上时先存在工作区）。有记错的可以直接说，我改。",
						),
					)
				: null;

			return h(
				"div",
				null,
				h("button", { type: "button", className: "pmf-back", onClick: s.onBack }, "← 返回全部需求"),
				head,
				s.notice ? h("div", { className: "pmf-notice " + (s.noticeKind || "") }, s.notice) : null,
				stageBlock,
				actions,
				swimBlock,
				blockerBlock,
				h("div", { className: "pmf-quiet" }, changesBlock, lessonsBlock),
			);
		}

		/* ===================== 面板 ===================== */

		function Panel() {
			const h = hMake;
			const s = useBoard();
			return h(
				"div",
				{ className: "pmf-root", "data-dsh-plugin": "dsh-pm-flow", "data-dsh-part": "pm-flow-panel" },
				h(Style),
				h(
					"div",
					{ className: "pmf-inner" },
					h(
						"div",
						{ className: "pmf-top" },
						h("div", null, h("div", { className: "pmf-eyebrow" }, "PM FLOW"), h("h1", null, "需求进度看板")),
						h(
							"button",
							{ type: "button", className: "pmf-refresh", onClick: s.reload, disabled: s.busy, title: "刷新看板", "aria-label": "刷新看板" },
							s.busy ? "…" : "↻",
						),
					),
					s.sel
						? h(DetailView, {
								data: s.detail,
								viewed: s.viewed,
								setViewed: s.setViewed,
								laneFilter: s.laneFilter,
								setLaneFilter: s.setLaneFilter,
								addOpen: s.addOpen,
								setAddOpen: s.setAddOpen,
								busy: s.busy,
								notice: s.notice,
								noticeKind: s.noticeKind,
								act: s.act,
								onBack: s.backToBoard,
							})
						: h(Overview, {
								rows: s.rows,
								err: s.err,
								busy: s.busy,
								notice: s.notice,
								noticeKind: s.noticeKind,
								onOpen: s.openProject,
								onCreate: s.create,
								onReload: s.reload,
							}),
				),
			);
		}

		/* ===================== 左侧栏图标 ===================== */

		function SidebarIcon() {
			const h = hMake;
			return h(
				"span",
				{ "data-dsh-plugin": "dsh-pm-flow", "data-dsh-part": "pm-flow-icon", style: { display: "flex", alignItems: "center", justifyContent: "center" }, title: "需求进度看板" },
				h(
					"svg",
					{ width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true" },
					h("rect", { x: 1.5, y: 1.5, width: 5.5, height: 5.5, rx: 1.4, stroke: "currentColor", strokeWidth: 1.3 }),
					h("rect", { x: 9, y: 1.5, width: 5.5, height: 5.5, rx: 1.4, stroke: "currentColor", strokeWidth: 1.3, opacity: 0.55 }),
					h("rect", { x: 1.5, y: 9, width: 5.5, height: 5.5, rx: 1.4, stroke: "currentColor", strokeWidth: 1.3, opacity: 0.55 }),
					h("rect", { x: 9, y: 9, width: 5.5, height: 5.5, rx: 1.4, stroke: "currentColor", strokeWidth: 1.3 }),
				),
			);
		}

		/* ===================== 模型名旁的 Rester 标记 ===================== */

		function AgentBadge() {
			const h = hMake;
			return h(
				"span",
				{
					className: "pmf-badge",
					"data-dsh-plugin": "dsh-pm-flow",
					"data-dsh-part": "agent-badge",
					title: "pm-flow 已加载 · Rester 调度中",
					"aria-label": "pm-flow 已加载，Rester 调度中",
				},
				h("span", { className: "pmf-badge-dot" }),
				AGENT_NAME,
			);
		}

		/* ===================== 注册 ===================== */

		const name = "pm-flow-client";
		const inject = ["slots"];

		/**
		 * Rester 标记为什么挂在 conversation.input.right 而不是 conversation.input.model.label：
		 *
		 *   label 是 single 槽位，壳子的调用是
		 *     renderSlot("conversation.input.model.label", {provider, model, placement, selected},
		 *                { fallback: model.name })
		 *   第三参 fallback 的语义是「没人注册才渲染模型名」——注册进去就把模型名顶掉了，
		 *   而且这个函数在下拉菜单每一项里也会被调用，等于连菜单里的模型名一起盖。
		 *
		 *   right 是 list 槽位（只追加、不替换），渲染位置在
		 *     standardControls.children = [ renderSlot("conversation.input.right"), renderSlot("conversation.input.model") ]
		 *   正好在模型选择器左边。模型选择器本身一个字都不碰。
		 */
		function apply(ctx) {
			const slots = ctx.slots;

			const stopBadge = slots.inject("conversation.input.right", () =>
				slots.register({ name: "conversation.input.right", id: "pm-flow-agent", order: 90, label: () => AGENT_NAME }, AgentBadge),
			);

			// 左侧活动栏：图标 + 主区面板（面板用同一个 id 作为 main 槽的 key）
			const stopIcon = slots.inject("sidebar.panellist", () =>
				slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 40, label: () => "需求进度看板" }, SidebarIcon),
			);

			const stopPanel = slots.inject("main", () => slots.register({ name: "main", key: PANEL_ID }, Panel));

			ctx.effect?.(() => () => {
				stopBadge?.();
				stopIcon?.();
				stopPanel?.();
			}, "pm-flow: agent badge + board panel");
		}

		exports.name = name;
		exports.inject = inject;
		exports.apply = apply;
		return module.exports;
	},
});
