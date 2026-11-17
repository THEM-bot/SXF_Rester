/**
 * 给模型用的 `obsidian` 工具定义。
 *
 * 设计取舍：只暴露「读」和「写一篇结构化笔记」两类动作，不做通用文件操作。
 * 原因是通用 CRUD 很容易让模型把知识库写成一堆无 frontmatter 的散装 md；
 * 结构化的 remember/经验写入会强制带 type/tags/requirement，几个月后还能搜到。
 */

export const OBSIDIAN_TOOL_NAME = "obsidian";

export const OBSIDIAN_DESCRIPTION = `读写用户的 Obsidian 知识库（长期记忆：需求档案、经验、术语、决策、以及「你被用户指正过什么」）。

什么时候用：
· 想确认「以前是不是踩过这个坑/这个字段的坑」→ action=recall（先搜再下结论，别凭印象）
· **用户当场指出你做错了 / 说「不是这样，应该……」→ 立刻 action=lesson**（这一步不许省、不许等用户说「记下来」）
· 想把一条可复用的经验记下来（不是被指正）→ action=remember（写进 20-经验/对应子目录）
· 想把某个需求的材料与 PRD 同步进知识库 → action=sync
· 想知道知识库连没连上、有几条指正还没沉淀 → action=status

什么时候不用：当前需求的正式产物仍在工作区（docx/req.json），知识库是**副本与提炼**，不是真相源。

经验该怎么写（agent 最容易做错的地方）：
· 写经验用 noteTitle（不是 title）传标题：一条经验只讲一件事，标题就是结论（「研效通 R01 没有父需求字段」而不是「研效通踩坑记录」）
· 必须写「下次怎么办」——只写现象的经验等于没写
· 有出处就写出处（哪个需求、哪次评审、哪个文档），以后能追溯
· 不要把某个需求的具体业务规则写成普适经验：那属于「业务口径」类，要标注适用范围

被指正（action=lesson）和一般经验的区别：
· lesson 是**用户说的**，格式固定四段：发生了什么 / 我错在哪 / 正确做法 / 怎么判断适用
· 先落工作区（知识库没连上也不会丢），连上后再跟 note sync 一起沉淀到 60-被指正过/
· 不要一边道歉一边总结成感想，四段里第三段必须是「下次照着做的动作」`;

export const OBSIDIAN_PARAMETERS = {
    action: {
        type: "string",
        enum: ["status", "recall", "remember", "lesson", "sync", "read", "tree"],
        description:
            "status=连通性与未沉淀条数；recall=检索（优先返回被指正记录）；remember=写一条经验；lesson=记一条「用户指正了我」；sync=同步当前工作区；read=读一篇；tree=列目录",
    },
    query: { type: "string", description: "recall 的关键词" },
    path: { type: "string", description: "read/tree 的 vault 内相对路径" },
    // 参数名不能叫 title：实测某些 OpenAI 兼容网关（如 www.deponia.me）收到名为 title 的
    // 工具参数会直接挂住，120 秒后 Cloudflare 返回 524 —— 与描述内容、是否带 description 无关，
    // 只改名就好（action+title → 524；action+noteTitle → 200）。同义改名是唯一稳定的规避方式。
    noteTitle: {
        type: "string",
        description: "remember 的笔记标题（就是结论，不要用「XX记录」）；lesson 可选，不给就按内容截",
    },
    content: { type: "string", description: "remember 的正文 Markdown（含「下次怎么办」）" },
    category: {
        type: "string",
        enum: ["pitfall", "rule", "dev", "howto", "correction"],
        description: "remember 的分类：pitfall=踩坑与限制 rule=业务口径 dev=领域规则 howto=写法与流程 correction=被指正过",
    },
    // ---- lesson 专用 ----
    what: { type: "string", description: "lesson：当时发生了什么（用户指出了什么，尽量用原话）" },
    right: { type: "string", description: "lesson：正确做法（下次照着做的具体动作）" },
    wrongKind: {
        type: "string",
        enum: ["事实错", "判断错", "越界了", "偏好"],
        description: "lesson：错在哪 —— 事实错=信息不对；判断错=该问没问/自己拍板；越界了=做了不属于你的决定；偏好=用户明确表达的习惯",
    },
    check: { type: "string", description: "lesson：怎么判断适用（什么情况下这条成立、什么情况下不成立）" },
    tags: { type: "array", items: { type: "string" }, description: "remember 的标签" },
    requirement: { type: "string", description: "关联的需求名（可选）" },
    dir: { type: "string", description: "sync / lesson 的工作区路径；省略则用当前唯一工作区" },
    includeDocx: { type: "boolean", description: "sync 时连 docx 一起（默认只同步 md）" },
};

export const OBSIDIAN_OUTPUT_SCHEMA = {
    type: "object",
    properties: {
        ok: { type: "boolean" },
        action: { type: "string" },
        error: { type: "string" },
        text: { type: "string" },
        path: { type: "string" },
        hits: { type: "array", items: { type: "string" } },
        notes: { type: "array", items: { type: "string" } },
    },
    required: ["ok", "action"],
    additionalProperties: true,
};

export function renderObsidian(value) {
    const out = [];
    if (!value?.ok) {
        out.push({ type: "text", text: `✗ ${value?.error ?? "知识库操作失败"}` });
        return out;
    }
    if (value.text) out.push({ type: "text", text: value.text });
    else out.push({ type: "text", text: `✓ ${value.action}` });
    return out;
}
