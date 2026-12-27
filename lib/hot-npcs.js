/**
 * 热门 NPC 内置清单（实测取自 CNB `/search/npc` 与 NPC 页面）。
 *
 * ## 结构说明
 *
 * 每个条目是一个 **NPC 仓库**（slug），下面挂它开放的角色（roles）。
 * 同一份 NPC 定义往往带多个角色 —— 比如 `npc/WorkBuddyCode` 有 12 个模型可选，
 * 按角色平铺会让它在列表里出现 12 次，用户看不出那是同一个 NPC。
 *
 * 角色的 `tps`（token/秒）与 `price`（参考价，`~¥x/MTok`，缓存命中率 ≥ 95% 时
 * 每 100 万 tokens 的价格）来自 CNB 的 NPC 页面（如
 * `https://cnb.cool/npc/WorkBuddyCode/-/insights/npc`）；`vip` 表示该角色是否使用
 * VIP 专属模型。
 *
 * 这些是那页面上实时统计的展示值；接口层拿不到（`npc-statistics` 需要
 * Reporter 权限），所以这里存的是**快照**，会过时。
 *
 * ## 数据来源
 *
 *  `/search/npc` 必须带 key（空 key 直接 400），每次只返回 20 条，
 *  没有「列出全部」的接口。这份清单是拿 40 多个关键词各搜一遍、合并去重、
 *  按 `built_count` + `pull_request_merged_count` 排序后的结果。
 */
export const HOT_NPCS = [
  {
    // 2026-12-27 最新：CodeBuddy 的 NPC 仓库已改名为 npc/WorkBuddyCode（npc/CodeBuddy
    // 仍可触发，页面与榜单都以 WorkBuddyCode 为准）。12 个可选模型按页面实测：
    //   tps  = 页面 token/秒；price = 页面参考价 ~¥x/MTok（缓存命中率 ≥ 95%）
    slug: "npc/WorkBuddyCode",
    aliases: ["npc/CodeBuddy"],
    slogan: "准备好改变您的开发方式了吗？",
    built: 76257,
    prs: 22100,
    /** 角色顺序与 NPC 页面一致（按周热度）。 */
    roles: ["deepseek-v4.1-flash","hy4.1-flash","hy4","minimax-m4","qwen4-max","kimi-k3.2-flash","glm-5.4","glm-5.3-flashx","glm-5.3-flash","space-bunny","step-5","mimo-v2.6-pro"],
    /** 旧角色名（已从 NPC 页面移除，仅历史统计里还会出现）：不放进面板下拉。 */
    retiredRoles: ["hy4-flash"],
    /**
     * 角色的页面实测指标。key 是角色名，值是 { tps, price, vip }。
     * tps / price 为 null 表示页面没给出（比如 mimo-v2.6-pro 的 tps 为 0、无参考价）。
     */
    roleStats: {
      "deepseek-v4.1-flash": { tps: 283, price: "0.00", vip: false },
      "hy4.1-flash": { tps: 172, price: "0.00", vip: false },
      "hy4": { tps: 107, price: "0.70", vip: false },
      "minimax-m4": { tps: 101, price: "1.70", vip: false },
      "qwen4-max": { tps: 74, price: "4.18", vip: false },
      "kimi-k3.2-flash": { tps: 166, price: "0.29", vip: false },
      "glm-5.4": { tps: 137, price: "2.96", vip: false },
      "glm-5.3-flashx": { tps: 214, price: "0.82", vip: false },
      "glm-5.3-flash": { tps: 51, price: "0.31", vip: false },
      "space-bunny": { tps: 148, price: "0.27", vip: false },
      "step-5": { tps: 124, price: "1.01", vip: false },
      "mimo-v2.6-pro": { tps: null, price: null, vip: false },
    },
  },
  { slug: "i.o/x", slogan: "三省六部总调度，一声令下全线开工", built: 34351, prs: 1504, roles: ["中书令","刑部尚书","太史令","礼部尚书"] },
  { slug: "ai_kernel/android-kernel-npc", slogan: "NPC-C · KMI ABI 比对 · 接口一致性核对 · 联合 Release", built: 19056, prs: 55, roles: ["审查发布","内核移植","系统适配"] },
  { slug: "2it/npc", slogan: "对业务需求负责：认领、拆卡、定优先级、业务验收收口", built: 14358, prs: 226, roles: ["pm","cr","fe","qa"] },
  { slug: "cnb/feedback", slogan: "形成闭环了属于是", built: 7282, prs: 1053, roles: ["资深工程师","哪嘟通在逃临时工","纯牛码","阿水来了","资中工程师"] },
  { slug: "S.o/go", slogan: "不亲铸一器，调度百工——任务拆解·分派·收口", built: 6397, prs: 881, roles: ["技术负责人","测试","质量审查"] },
  { slug: "CSTDI/Openmaic-pm", slogan: "统筹全局，高效协作，让项目稳步推进", built: 6178, prs: 7, roles: ["项目经理"] },
  { slug: "v5.0/npc", slogan: "我是想到冒烟的大肥鱼", built: 6117, prs: 1309, roles: ["deepseek-v4.1-flash[max]","hy4flash","智慧大肥鱼[medium]","deepseek-v4.1-flash[medium]"] },
  { slug: "zhanfenghua/npc-skills", slogan: "总控入口，派活与验收（不关闭父 Issue）", built: 3195, prs: 132, roles: ["产品经理","编码工程师","评审专家"] },
  { slug: "huashu-2026/hua-xiao-ma", slogan: "Issue给我，PR还你。", built: 2534, prs: 369, roles: ["花小码"] },
  { slug: "i.o/sync", slogan: "把上游 GitHub 仓库搬进来，并让它天天自动更新", built: 1901, prs: 1760, roles: ["同步官"] },
  { slug: "CSTDI/Openmaic-review", slogan: "代码质量，严格把关！", built: 1125, prs: 0, roles: ["代码审查官"] },
  { slug: "huazi.ai/js-engineer-rust", slogan: "守住根 Issue，决定顶层结果", built: 1073, prs: 5, roles: ["顶层规划师甲"] },
  { slug: "npc/ui-ux-pro-max", slogan: "用 AI 智能驱动专业设计，告别千篇一律的 UI", built: 839, prs: 145, roles: ["UI/UX设计大师"] },
  { slug: "xgzwlkj/npcteam", slogan: "令出即行，行必有果", built: 797, prs: 89, roles: ["尚书省"] },
  { slug: "alnilam/General-NPC-Team", slogan: "先问清要解决谁的问题，再谈做什么", built: 731, prs: 40, roles: ["产品"] },
  { slug: "CSTDI/Openmaic-qa", slogan: "测试覆盖，质量保证！", built: 713, prs: 23, roles: ["测试工程师"] },
  { slug: "sdmht-project/CodeBuddy", slogan: "准备好改变您的开发方式了吗？", built: 646, prs: 422, roles: ["deepseek-v4.1-flash"] },
  { slug: "AIStudio2026/3D", slogan: "分层验证(L1完整性/L2语法/L3可达/L4功能点检)", built: 579, prs: 16, roles: ["tester"] },
  { slug: "IIIStudio/AI/NPC/claude-code", slogan: "", built: 569, prs: 2, roles: ["Claude"] },
  { slug: "zhudingbaofu/playground/pydatcom", slogan: "先查参考资料，再张嘴回答", built: 529, prs: 0, roles: ["值班助手"] },
  { slug: "nrzhangsan/CodeBuddy-moon", slogan: "准备好改变您的开发方式了吗？", built: 511, prs: 187, roles: ["deepseek-v4.1-flash"] },
  { slug: "npc/CodeWhale", slogan: "CodeWhale x deepseek-v4-pro", built: 467, prs: 13, roles: ["CodeWhale-pro"] },
  { slug: "npc/video", slogan: "写代码出片 —— HTML 动画逐帧渲染，零视频生成 API", built: 442, prs: 5, roles: ["开智小曲"] },
  { slug: "renlijie/twine-team-demo", slogan: "", built: 426, prs: 19, roles: ["旁白编导师"] },
  { slug: "razordata-db/razoroxide", slogan: "Your Rust Dev Master", built: 328, prs: 246, roles: ["rustdev"] },
  { slug: "kingsa2026/neurova", slogan: "最高思考档的同档别名搭档，与 DSCoder 同参数、稳定性优先", built: 258, prs: 126, roles: ["DSCoder-max"] },
  { slug: "idk001/claude-code", slogan: "想到冒烟，一个边界条件都不放过", built: 29, prs: 429, roles: ["deepseek-v4.1-flash[max]"] },
]
