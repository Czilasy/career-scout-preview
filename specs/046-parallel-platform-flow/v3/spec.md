# Feature Specification: 多平台「全部」聚合层回归单平台业务（B096 V3）

**Feature Branch**: `main`（用户明确不建分支）
**Created**: 2026-12-11
**Status**: 需求已冻结（Rev.3，两轮独立审查后回改）；实施按 `tasks.md` 推进
**Supersedes**: `../v2/spec.md`（仅取代其与本文冲突处）
**Input**: 2026-12-11 双平台只读审查 + 用户逐条确认的边界质询 + 两轮独立审查回改（Rev.3）

## 版本定位与继承边界

- V3 是同一业务主体（046）上的增量修订，不新开编号、不推倒 V1/V2。
- `v1/`、`v2/` 正文全部只读归档，一个字不改。
- 唯一允许改动的既有文档是 `../INDEX.md` 的「当前版本」段（版本指针与 v3 状态摘要），不改历史记录段落。
- V1/V2 中未被本文明确替换的需求继续有效；冲突时以 V3 为准。
- V3 不新增产品能力，只把「全部」拉回它本来的位置：聚合。

## 一、核心需求（一句话）

**「全部」就是单平台合起来：同一套业务逻辑，行为完全一致，只是两个平台并行跑；「全部」层只做聚合，不做任何业务判断。**

## 二、已确认边界（用户逐条确认，冻结）

### B-01 「全部」只有三件职责

1. 建这一轮（创建流程与两条轨道，记录归属）。
2. 把**同一套单平台业务逻辑**分发给两个平台执行。
3. 把两边结果**原样**摆在一起展示。

除此之外，「全部」层不得出现任何业务判断。

### B-02 单平台是唯一规则来源

任何「这一步该怎么做」的问题，答案只能来自单平台现有实现。
「全部」不发明规则、不新增状态、不另写判定；有疑问就去读单平台代码，而不是在聚合层设计。

### B-03 一码归一码：失败与结果互不冒充

- 一条轨失败 → 停在 03 报错；这条轨没有可展示岗位时，04 不显示这个平台。
- 另一条轨正常 → 04 正常显示该平台结果，不受兄弟轨失败影响。
- **只要该平台已经产出可展示岗位，哪怕之后报错，04 照常展示这些岗位；轨道仍保持失败状态，04 不再重复显示「未完成 AI 筛选」文案（已有判定岗位就是已筛选）。**
- 失败轨不产岗位时，不从别处捞岗位补进 04；不从兄弟轨、不从别的轮次借。

### B-04 「可展示结果」的定义（唯一定义，不得再解释）

一个平台在 04 显示，当且仅当满足以下之一：

1. **有结果轮**：`result_run_id` 指向一条已保存的结果快照 → 展示该快照的筛选结果。
2. **该轨自己的 run 已持久化岗位**：无 `result_run_id`，但其 `screen_run_id` 或 `scrape_run_id` 已有持久化岗位 → 展示这些岗位。若岗位已有 AI 判定（`screening_results`），按已判定分桶展示，`message` 为空，轨道状态仍为 `failed`；若只有抓取岗位、没有 AI 判定，展示岗位并由 `message` 标注「未完成 AI 筛选」；分桶沿用单平台现状，不在本轮重设。
3. **抓取完成但从未开始 AI**：无 `screen_run_id`，状态为「已抓取、未筛选」→ 按单平台 B038 同一口径展示「待筛选」。

以下情况**不在 04 显示该平台**：

4. 该轨没有任何持久化岗位，且没有结果轮 → 只在 03 显示报错。

判据是「这个平台自己有没有可展示的岗位」，不是「这条线成功没成功」，也不是「有没有 result_run_id」。第 2 条与第 1 条并列，不得用第 1 条把失败轨已判定的岗位排除掉。

- 第 2 条的数据来源只能是该轨自己的 `screen_run_id` / `scrape_run_id`；禁止从兄弟轨、其它 Flow、其它轮次补数据。
- 第 2 条不是新发明的第三种结果来源：它与单平台「失败时已有部分岗位仍展示」的既有口径同源（`../v2/spec.md:105`、`tests/test_b096_flow_store.py:248-348`）。
- 第 2 条不改变轨道状态：轨道仍是 `failed`；04 显示的是该轨自己已落库的岗位，两者互不冒充。

### B-05 「有待确认」挂在结果轮，不挂在轨道

- 轨道状态只回答「这条线跑完没」；跑完就是 `done`，这是对的，不改。
- 「有没有待确认」由结果轮自身状态（`partial`）回答，与单平台同一口径。
- 判定「这一轮是否彻底完成、能否冷启动自动归档/自动开新一轮」，一律读结果轮状态，不读轨道状态。
- 结果轮状态缺失（无 `result_run_id`）一律视为「未彻底完成」，不得当成已完成。

### B-06 展示层与状态投影的边界

- **不动**：结果页组件、分桶、排序、阅读现场（筛选、滚动、展开）。
- **允许修**：状态投影与结果来源取数（例如「轨道状态被当成结果状态」「结果来源槽位串轮」）。
- 这两件事必须分开说，不得用「展示层不动」当作拒绝修状态投影的理由。

### B-07 外壳各自保留，只统一业务函数

- 单平台继续直接跑，不塞进 Flow 外壳。
- 「全部」保留托管账本（`flows` / `flow_tracks`），账本只记「谁在跑、跑到哪」，不承载业务判断。
- 两边启动、提交、终态、结果来源、导出、重抓、失败轨重试必须调用同一份业务函数。
- 「同一份业务函数」指同一业务判定/取数只有一处实现；外壳的动作 URL 可以不同（轨道托管 vs 单任务实例），但动作能力判定必须同源。

### B-08 单平台自身的问题一起修

本次不只做「对齐」；查证中确认的单平台侧真问题一并修，避免把错误行为复制成「标准」。

### B-09 本轮未结束时禁止切换平台

「全部」本轮未结束时，不得切到单平台；切换入口本身必须有守卫，不能只靠按钮禁用。
切换不得清空第 3 页现场（抓取/筛选快照、错误轨道）。

### B-10 动作判定（暂停/继续/结束保存/停止）在本轮范围

FR-017 要求追踪「实际执行、动作判定与结果处理」。动作判定属于本轮范围：
双平台每条轨的暂停、继续、结束并保存、停止，必须与单平台使用同一套能力判定与同一套实例级动作实现；不得另写第二套判定。
若核对证明现有实现本就复用同一套后端实例级动作，只补结构证据与回归，不为了「看起来统一」而改 URL。

### B-11 验收必须三层

1. **结构检查**：证明同一件事只有一处实现（详见 SC-001）。
2. **接口层**：逐条证明终态、结果来源、导出、重抓、重试的行为。
3. **真实双平台端到端**：真实账号跑一轮，证明「使用者看到的一样」。

前两层自动跑；第三层需用户单独授权后才能执行。

### B-12 工作方式

- 不建分支，在 `main` 工作区完成。
- 不提交、不推送、不发布，除非另行授权。
- 工作区已有改动原样保留，作为本次实现起点（清单见 §七）。

## 三、已核实的差异与缺陷

判定标注：**已核实（代码）** / **已核实（代码+数据）** / **推断（代码）** / **未验证**。

### D-01 启动入口分叉（违反 FR-017 前半句）— 已核实（代码）

- 单平台：`webui/src/composables/useDiscoveryExecution.ts:578-668` 的 `startScrape`，先做范围预览与账号池预检，再提交 `/api/execute-search`。
- 「全部」：`webui/src/composables/useDiscoveryParallelFlow.ts:689-790` 在 `start()` 内自行拼装并提交同一接口（`746-770`）。
- 后果：参数与门禁各维护一份，已直接造成 D-02、D-03、D-14。

### D-02 双平台提交曾漏 `pages` / `scope_digest` — 已落地，未验收

- 已在 `useDiscoveryParallelFlow.ts:746-770` 补齐；单平台对照 `useDiscoveryExecution.ts:639-655`。
- 后端 `webui/exec_search_api.py:228` 的 `pages, 3` 仅为完全未带页数时的兜底。
- 本条属于 §七「前置基线」，不算本轮待实现任务；验收仍按 SC-002。

### D-03 双平台缺账号池前端预检 — 已核实（代码）

- 单平台：`useDiscoveryExecution.ts:600-613` 请求 `/api/browser-accounts`，全未勾选时提示并停止。
- 「全部」：无同等检查，依赖 `exec_search_api.py:334-341` 在 Flow 已创建、轨道提交阶段兜底。
- 影响：不会放行无账号任务，但错误时机晚于单平台，且已建出一条空 Flow。

### D-04 双平台规模/`planned_pages` 提示只按当前草稿平台算 — 推断（代码）

- `webui/src/composables/useModeWarnings.ts:11-25` 只读单个 `scopePreview`。
- `webui/src/composables/useDiscoveryState.ts:629-648` 的 `scopePreview` 取当前 `draftPlatform` 槽位。
- `useDiscoveryParallelFlow.ts:708-712` 分别预览两平台，但未写回两个槽位。
- 后果：大任务提示可能漏掉另一条轨。真实触发待实测。

### D-05 `partial` / `unverifiable` 结果发布已放开，但终态未贯通 — 已核实（代码）

- `webui/runners/ai_screen_task.py:450-467` 已允许 partial/unverifiable 生成结果快照。
- `webui/store_flow_claims.py:513-519` 的 `complete_flow_track` 写 `status='done'`——**这是正确的**（B-05：轨道只回答跑完没），**不改**。
- 真正错的是前端：`webui/src/composables/useDiscoveryResults.ts:621` 把 `track.status` 塞进 `data.status`，`:299-301` 再据此判断「有待确认」。
- 数据佐证（历史形态）：Flow `a7afd9ed76a548b6` 的 BOSS 轨 `status=failed`、`screen_run_id=7ea56882b6f44099`；该 run `status=failed`、`pending_count=6`、白箱 `conclusion=partial`、`ai_fine` 单元 `status=incomplete`。**这是修复前的失败轨形态，只能证明旧缺陷，不能证明新形态；新形态需新 fixture。**

### D-06 失败轨的结果发布与展示口径 — 已核实（代码）

- `ai_screen_task.py:450-463` 对 `frozen_flow_id` 且 `conclusion=='failed'` 的轨道直接 `return`，不保存结果轮。
- 单平台无 `frozen_flow_id`，走不到该分支，照常走 `save_finished_round`（`ai_screen_task.py:465-467`）；有岗位时落 `partial` 轮，零岗位时 `save_finished_round` 返回 `None`（`webui/result_rounds.py:122-125`）。
- 结论：这是 Flow 专属分支造成的差异，不是单平台规则。正确做法不是简单删掉分支（那会让 `complete_flow_track` 把轨道写成 `done`，丢掉 03 的失败事实），而是：有岗位时按单平台同一保存路径落结果轮，再把 `result_run_id` 绑定到该轨，**轨道状态保持 `failed`**；零岗位时才走 `flow_result_empty`。
- 已有失败轨兼容投影（`webui/store_flow_results.py` 中从该轨 `screen_run_id` 的 `screening_results` 取已判定岗位的那一段，按语义定位）是**正确行为**，必须保留并纳入验收；不得按「回退自造投影」删除。
- 已有回归：`tests/test_b096_flow_store.py:248-307`（失败轨仅抓取岗位仍可见、标注未完成 AI 筛选）与 `:309-348`（失败轨已判定岗位 match/not_match/uncertain 仍可见；该用例断言 `message == ""`，与本 Spec B-04 第 2 条一致）。

### D-07 结果来源槽位串轮 — 已核实（代码）

- `useDiscoveryResults.ts:490` 加载单平台最新结果时只写当前平台槽位，未清另一槽位。
- `useDiscoveryResults.ts:768-769` 进入历史轮时只写 `resultRunIds[detail.platform]`，未清另一槽位。
- `useDiscoveryResults.ts:884-891` 导出时同时读取两个槽位。
- 后果：历史轮/单平台结果导出可能带出当前轮另一平台。

### D-08 `run_ids` 导出缺画像校验且静默部分导出 — 已核实（代码）

- `webui/results_api.py:511-529`：`get_screening_run(run_id)` 与 `load_latest_pipeline_result(run_id)` 均未传 `profile_id`。
- 对照 `/api/latest-pipeline-result`：`results_api.py:351-352` 传了 `profile_id`。
- `results_api.py:528-529` 对空 payload 直接跳过，仍可能返回 200 的部分 CSV。
- 前端 `useDiscoveryResults.ts:884-891` 只把非空 id 拼进 `run_ids`，也不带 `profile_id`；缺轨时后端根本收不到「缺了哪条」的信号。
- 后果：跨画像可导出；少一条轨时用户无感知。

### D-09 失败轨 CSV 取数 — 已核实（代码），随 D-06 收敛

- `useDiscoveryResults.ts:606` 的 `nextResultRunIds[platform]` 只取 `result_run_id`；失败轨为空。
- D-06 修好后失败轨也有结果轮或该轨自己的岗位投影；导出必须与 04 展示同源，不新增取数来源。

### D-10 失败轨「全部重抓」— 已核实（代码+数据），随 D-06 收敛

- `useDiscoveryResults.ts:607-610` 把 `_result_run_id` 设成 `screen_run_id`。
- 后端 `webui/pipeline_jobs_api.py:457-501` 只认 `screening_pending_results` 或结果快照。
- 数据：`7ea56882b6f44099` 待确认 6 条，`screening_pending_results` 为 0。
- D-06 收敛后失败轨有结果轮，重抓回到单平台同一条路；不得把 `screen_run_id` 当结果轮传给重抓接口。

### D-11 未结束时切平台 — 已核实（代码），已落地，未验收

- 原缺陷：`DiscoveryView.vue:589` 的 `:disabled="scopeLocked && !parallelFlow.hasUnfinishedRound.value"` 逻辑写反。
- 现已改为 `:disabled="scopeLocked"`；`useDiscoveryFlowCoordinator.ts:116-134` 增加未结束守卫。
- 本条属于 §七「前置基线」，但必须保留为 SC，防止后续回退。
- 注意：守卫依赖 `flow.hasUnfinishedRound`，其状态集合见 `useDiscoveryParallelFlow.ts:73-78`；一条轨失败且流程被推导为 `failed` 时不算未结束（`webui/store_flow_core.py:95-116`），此时允许切换是单平台同口径的「已结束」语义，不是缺陷。

### D-12 `flow.start("boss"/"zhilian")` 走同一套自造提交 — 已核实（代码）

- `useDiscoveryParallelFlow.ts:689-770` 对 `selection !== "all"` 仍走同一份自拼请求体。
- 生产入口目前只有 `useDiscoveryFlowCoordinator.ts:663` 的 `start("all")`；单平台分支在测试中被使用。
- 结论：要么一并改调共用函数，要么明确标注该分支仅测试使用并加守卫。**不得留一条会自己拼请求的生产路径。**

### D-13 失败轨重试链 — 推断（代码），待核对

- `webui/flow_submission_service.py:165-226` 的 `retry_failed_track` 与 `webui/flow_track_recovery.py` 的 `retry_failed_ai_track` 是 Flow 专属重试入口。
- `webui/flow_preflight_recovery.py:51-56` 的 `pages = int(script_params.get("pages") or 3)` 只在旧快照缺页数时回退 3；新快照带页数时保留原值（同文件 `:85-90` 用冻结 scope 回写页数）。
- 现有证据只支持「需要核对参数/快照恢复是否与单平台同源」，**不能断言存在第二套实现**。
- 结论：先核对再定；若不一致则最小收敛，若一致则补证据，不硬抽函数。

### D-14 `freezeSearchScope` 重复实现且缺省页数不一致 — 已核实（代码）

- `useDiscoveryParallelFlow.ts:655-687` 直接请求 `/api/search-scope/preview`，与 `useDiscoverySearch.ts:559-604` 的 `refreshScopePreview` 重复。
- `useDiscoveryParallelFlow.ts:660` 的 `const pages = Number(context.pages ?? 1)`：缺省 1；单平台 `useDiscoveryState.ts:785` 缺省 3。
- 正常弹窗路径会传 3，但程序化/恢复路径可能走 1。

### D-15 interrupted / 刷新恢复 / 冷启动 — 未验证（代码）

- `interrupted` 在 `useDiscoveryParallelFlow.ts:73` 属「未结束」，在 `:78` 不属「锁新轮」；`store_flow_core.py` 的推导也有专门分支。
- 单平台对 interrupted 的展示与出路，双平台是否有同等口径，未逐条核对。
- 冷启动收场见 `useDiscoveryFlowCoordinator.ts:699-713`，只处理「无现场、已收尾、有结果、无问题态」的轮次；与单平台 `useDiscoveryTasks.ts:1028-1088` 的自动新一轮口径是否一致，未核对。
- 判定：**未验证**，本轮必须补核对任务与验收，不能以「已写进 Spec」代替验证。

## 四、验收标准

### SC-001 结构：同一件事只有一处实现（阻断）

必须存在自动化检查，覆盖以下每一项（生产源码，不含测试与 mock）：

1. `/api/execute-search` 只有一处调用点。
2. `/api/search-scope/preview` 只有一处调用点。
3. 账号池预检只有一处实现。
4. 结果状态只有后端 `result_status` 一处派生；前端不得用轨道状态推导结果状态。
5. `resultRunIds` 只由一个写入 helper 更新（单平台、历史、双平台三条路径共用）。
6. 岗位 `_result_run_id` 只由结果投影一处标注，导出与重抓都读这一处结果。

检查方式以「引用同一函数对象」为主，源码扫描为辅；扫描范围必须写明「排除 `__tests__`、`*.spec.ts`、`tests/`、mock/fixture」。

### SC-002 提交一致（阻断）

同一组关键词、城市、地点、页数、条件下，单平台与「全部」提交到 `/api/execute-search` 的请求逐项一致：

- `script_params`：`keyword`、`city`、`locations`、`pages`、`filters`（以及单平台现有 `buildSearchScriptParams` 产出的全部字段）逐字段相等；
- `scope_digest` 相等；
- `auto_screen_fields` 与所选平台冻结条件相等；
- `profile_summary` / `profile_facts` 相等；
- 缺省页数一律为 3，不得出现 1。

`cross_platform_dedupe` 单独验收：单平台在 `/api/ai-screen` 提交（`useDiscoveryExecution.ts:988`），双平台在 `/api/execute-search` 提交（`useDiscoveryParallelFlow.ts:769`）。两处必须读同一个开关函数、同一业务提交得到同一等效值；任一平台关闭/开启时，两模式对同一轮的影响一致。该项不并入上面的 `script_params` 逐字段比较，但同样阻断。

`selection` 为单平台时走 `flow.start("boss"/"zhilian")` 的路径，也必须满足以上全部字段一致（D-12）。

### SC-003 前置门禁一致（阻断）

- 账号池为空时，单平台与「全部」在同一时点、以同一提示阻断；「全部」不得先创建 Flow 再失败。
- 画像字数校验与「我已确认」、全国范围确认弹窗、平台可用性预检，两模式走同一入口、同一提示。
- `browser_busy` / tuning lease 冲突由后端同一处判定；前端不得出现只在一侧存在的前置拦截或只在一侧缺失的拦截。

### SC-004 终态与 04 展示一致（阻断）

- partial/unverifiable：结果轮为 `partial`，界面显示「完成，但有待确认」，不被当作彻底完成。
- 硬失败但有结果轮：04 照常显示该平台结果，03 保留报错；轨道状态必须仍是 `failed`，`result_run_id` 必须已绑定，二者同时成立。
- 硬失败、无结果轮、但该轨自己已持久化已判定岗位（`screening_results`）：04 显示这些岗位，按已判定分桶，`message` 为空，03 保留报错。
- 硬失败、无结果轮、该轨自己仅有已抓取岗位：04 显示这些岗位，`message` 标注「未完成 AI 筛选」并保留失败说明（与 `tests/test_b096_flow_store.py:248-307` 一致）；分桶沿用单平台现状。
- 硬失败且该轨零岗位：03 报错，04 不显示该平台。
- 抓取完成但从未开始 AI：04 按单平台 B038 显示「待筛选」。
- 任何情况下不得从兄弟轨或别的轮次补岗位。

### SC-005 结果来源隔离（阻断）

单平台结果、历史轮结果、当前双平台轮三者互不串轮；导出只包含当前查看那一轮的结果。
验收点：加载单平台最新结果、进入历史轮、退出历史回最新、切换平台后，另一平台槽位必须为空或为本轮真实值，不得残留上一轮。

### SC-006 导出（阻断）

- 前端导出携带 `profile_id`，并显式表达「哪条轨缺失」。
- 新轮失败轨必须有结果轮，导出按该结果轮取数；历史存量失败轨无结果轮时只读展示，不提供导出/重抓，不得静默补入。
- 后端 `run_ids` 分支按画像校验；任一条结果缺失时明确失败（409/404），不静默返回部分 CSV。
- 导出内容与 04 当前展示同源：04 显示的失败轨岗位，导出也必须包含；04 不显示的轨，导出不得偷偷补入。
- 失败轨有结果轮时，导出/重抓都以该 `result_run_id` 为准，不因轨道状态是 `failed` 而拒绝。

### SC-007 重抓（阻断）

有结果轮的轨道，「全部重抓」走单平台同一条重抓路径并成功受理；无结果轮时不出重抓入口。
失败轨已判定岗位的重抓，`source_run_id` 必须是该轨自己的结果轮；不得把 `screen_run_id` 当结果轮。

### SC-008 失败轨重试（阻断）

先核对再收敛：`/api/flows/<id>/tracks/<platform>/retry` 与单平台重试的参数、条件、快照恢复必须同源；核对发现不一致时最小修正。验收：

- 新快照带页数时保留原页数，不得回退 3；
- 条件、提交快照原样保留；
- 只影响本轨，不动兄弟轨。

### SC-009 未结束禁止切换（阻断）

「全部」本轮未结束时：
- 按钮禁用；
- 程序化/键盘路径被守卫拒绝；
- 被拒绝的切换不得改动任何现场：守卫必须在 `setDraftPlatform` 之前返回，断言 `scrapeTaskId`/`screenTaskId`/`scrapeSnapshot`/`screenSnapshot`/`scopePreview` 均未变化。
- 守卫依赖的「未结束」状态集合与 `useDiscoveryParallelFlow.ts:73-78` 一致；已收尾的失败轮允许切换，并按单平台草稿规则重置。

### SC-010 动作判定同源（阻断）

先核对：双平台每条轨的暂停、继续、结束并保存、停止，是否与单平台复用同一后端实例级动作与同一能力判定。验收矩阵：

| 动作 | 单平台入口 | 双平台入口 | 必须一致的能力判定 |
|---|---|---|---|
| 暂停 | `/api/task/pause/<runId>` | `/api/flows/<id>/tracks/<platform>/pause` | 仅 queued/running 可暂停；终态拒绝 |
| 继续 | `/api/task/resume/<runId>` | `/api/flows/<id>/tracks/<platform>/resume` | 仅 paused 可继续；failed 只走重试 |
| 结束并保存 | 单任务 finish-save | 轨道 finish-save | 已有结果可保存；终态不重复写 |
| 停止 | 单任务 cancel | 轨道 cancel | 仅活动态可停；兄弟轨不动 |

- 若同源：补结构证据与回归，不改 URL；
- 若不同源：收敛到同一实现，不得保留第二套判定。
### SC-011 规模提示（阻断）

双平台启动时，规模/`planned_pages` 提示覆盖两条轨，不只看当前草稿平台；两平台各自预览结果都写回各自槽位，提示取两轨合计口径。

### SC-012 interrupted / 刷新恢复 / 冷启动（阻断）

| 场景 | 单平台预期 | 双平台必须一致 |
|---|---|---|
| `interrupted` | 显示中断；不自动开新一轮；已有结果仍可查看 | 轨道显示中断；不自动开新一轮；已有结果的轨道仍可查看 |
| 02 刷新 | 回到 02，已解锁入口不重新锁住 | 回到 02，两轨进度与已解锁入口不重新锁住 |
| 03 刷新 | 回到 03，保留筛选现场 | 回到 03，保留两轨筛选现场与错误轨道 |
| 04 刷新 | 回到 04，已有结果立即恢复 | 回到 04，已有结果立即恢复，落后轨完成后原地合流 |
| 冷启动（无本地现场） | 已收尾且有结果 → 按既有规则收场 | 同一规则；未结束/失败待处理/有现场不动 |
### SC-013 真实双平台（待授权）

真实账号跑一轮「全部」，与同条件单平台轮对照。比较口径（不比较岗位数量完全相等）：

- 提交参数逐字段一致；
- 终态映射一致（done / partial / failed / interrupted）；
- 结果来源一致（哪条轨读哪个 run）；
- 04 展示集合与导出集合一致（按平台、按判定分桶）；
- 03 报错与 04 结果互不冒充。

## 五、明确排除

- 不重设结果页组件、分桶、排序、阅读现场。
- 不改 `v1/`、`v2/` 正文。
- 不新增 Flow 业务状态（不给轨道加 `partial`）。
- 不为失败轨发明第三种结果来源（B-04 第 2 条是既有口径的显式化，不是新来源）。
- 不把单平台塞进 Flow 外壳。
- 不改跨平台去重策略（属 B106）。
- 不改数据库结构、不回写历史数据。
- 不提交、不推送、不发布、不重启服务。

## 六、待确认

- 历史存量失败轨（已有 `screening_results`、无结果轮，如 `7ea56882b6f44099`）按 B-04 第 2 条只读兼容展示，**不回写数据**；展示口径以单平台同形态为准，实现时补 fixture 固化。该形态只读，不提供导出/重抓；新轮失败轨由 T011 生成结果轮后正常导出/重抓。
- `interrupted` 的单平台口径（D-15）在实现阶段逐条核对后按 SC-012 验收。

## 七、前置基线（已落地、未验收，不算本轮任务）

以下改动已在工作区，作为实现起点保留；本轮只做验收与必要修正，不重写：

1. D-02：双平台提交补 `pages` / `scope_digest`（`useDiscoveryParallelFlow.ts:746-770`、`useDiscoveryFlowCoordinator.ts:578-582`）。
2. D-11：未结束禁止切换平台（`DiscoveryView.vue:589`、`useDiscoveryFlowCoordinator.ts:116-134`）。
3. 失败重试保留冻结页数（`flow_preflight_recovery.py:51-56,85-90` + 单测）。
4. `ai_screen_task.py:450-467` 允许 partial/unverifiable 发布结果；`store_flow_results.py` 失败轨已判定岗位投影（按语义定位）。
5. 导出 `run_ids` 多轮聚合（`results_api.py:501-560`）与前端双轨导出（`useDiscoveryResults.ts:878-891`）已有候选改动，未补画像校验与缺轨信号。
6. D-14 的 `pages ?? 1` 仍在 `useDiscoveryParallelFlow.ts:660`，属未修基线，由 T003 收敛。

**这些是「候选实现」，不是「已交付」。** 验收以本 Spec 的 SC 为准；基线里的错误实现按本 Spec 修正，不按「已改过」放行。
