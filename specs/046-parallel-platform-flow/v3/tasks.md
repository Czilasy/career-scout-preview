# Tasks: B096 V3 聚合层回归单平台业务

**Spec**: `./spec.md` ｜ **Plan**: `./plan.md`
**Date**: 2026-12-11 ｜ **Branch**: `main`（不建分支）｜ **Rev**: 3
**状态**: T000/T000b/T000c 已完成；T001–T036 已完成并有证据（T036 的 interrupted 仅测试级证据，见该条）

## 使用规则

- 每条任务必须能单独验收；完成时附证据（测试名、命令、结果）。
- 涉及真实 BOSS/智联的任务标「需授权」，未授权不得执行。
- 不得以单元测试冒充端到端。
- 不得修改 `v1/`、`v2/` 正文；只允许改 `INDEX.md` 的「当前版本」段（指针与 v3 状态摘要），不改历史记录段落。
- 本文件里的行号是 2026-12-11 的定位线索；执行时以语义与当前源码为准，不按旧行号盲删。

## Phase 0 — 文档与基线

- [x] **T000** 更新 `INDEX.md` 的「当前版本」段指向 v3（只改该段，不改历史记录段落）。验收：`INDEX.md` 的「当前版本」为 `v3`；历史记录段落未改。**已复核：当前版本段指向 v3，历史段落保持原样。**
- [x] **T000b** 复核 §七前置基线：逐项记录「已落地代码 + 已有测试 + 未验收点」，不得把候选实现当已交付。验收：基线清单与工作区一致，错误实现列入待修而不是放行。证据：D-14 `pages ?? 1` 已由 T003 收敛为 3；D-02/D-03/D-11/D-13 与失败轨投影均以 T001–T026 的源码与测试证据复核，未把候选实现直接当已交付。
- [x] **T000c** 记录 V3 起点时 `v1/**`、`v2/**` 的内容哈希清单（`git hash-object`），收口时复核零 diff。验收：哈希清单与本轮收口复核一致。

## Phase A — 共用提交层（阻断后续）

- [x] **T001** 新建 `discoverySubmission.ts`，实现 `buildSearchSubmission()`。验收：输出字段与单平台现有 `buildSearchScriptParams` 完全一致，并显式包含 `pages`；单平台 characterization 测试逐字段断言 `keyword`/`city`/`locations`/`pages`/`filters`/`auto_screen_fields`/`profile_facts` 不丢字段、不缺省。 证据：`discoverySubmission.spec.ts` 断言 keyword/city/pages/filters/profile_facts 与共用请求体；`useDiscoveryParallelFlow.spec.ts` 断言 auto_screen_fields；`DiscoveryView.spec.ts` B054 断言 locations；共用层 8 passed。
- [x] **T002** 实现 `preflightSearchSubmission()`（账号池、平台可用性、画像确认、全国范围确认）。验收：账号池为空时提示与单平台一致；画像未确认/字数不足/全国范围确认三条路径都有同一入口的测试。 证据：`discoverySubmission.spec.ts` 覆盖账号池为空、画像未确认、平台不可用；`DiscoveryView.spec.ts` B032 覆盖画像字数不足、B042 覆盖 scrape/one-click/智联三条全国范围确认入口。
- [x] **T003** 实现 `previewSearchScope()`，成为唯一 `/api/search-scope/preview` 调用点；缺省页数 3。验收：生产源码（排除 `__tests__`、`*.spec.ts`、`tests/`、mock/fixture）只有一处调用；`pages` 缺省为 3，不得为 1。 证据：同文件「previews through the one search-scope call site」（生产源码扫描排除 __tests__/*.spec.ts）与「defaults pages to 3 and never to 1」；`settingsApi.previewScope` 已删除，唯一调用点在 discoverySubmission.ts。
- [x] **T004** 实现 `submitSearch()`，成为唯一 `/api/execute-search` 调用点。验收：生产源码只有一处调用；单平台与双平台请求体逐字段一致（SC-002）。 证据：同文件「submits through the one execute-search call site」（生产源码只有一处）；8 passed。
- [x] **T005** 单平台 `startScrape` 改调 T001–T004。验收：`useDiscoveryExecution.spec.ts` 全绿；改造前后请求体快照逐字段相等（characterization）。 证据：`npx vitest run src/composables/__tests__/useDiscoveryExecution.spec.ts`（39 passed）；单平台 startScrape 改调 preflight/build/submit 共用层；`discoverySubmission.spec.ts`「builds identical requests for single-platform and Flow start」比较共用请求体（排除 Flow 专属字段）。

## Phase B — 聚合层接入

- [x] **T006** `useDiscoveryParallelFlow.start` 删除自造请求体与 `freezeSearchScope`，改调 T001–T004。验收：SC-001；不存在第二份 `script_params` 拼装。 证据：`useDiscoveryParallelFlow.ts` 已删除自造请求体与 freezeSearchScope；`npx vitest run src/composables/__tests__/useDiscoveryParallelFlow.spec.ts`（59 passed，含「submits the frozen pages and scope digest with each platform search」）。
- [x] **T007** 预检前移到创建 Flow 之前。验收：SC-003；账号池为空时断言 `/api/flows` 未被调用。 证据：`useDiscoveryParallelFlow.start` 的 preflight 在 `request("/api/flows")` 之前；`discoverySubmission.spec.ts`「blocks an empty account pool before any Flow is created」断言 `/api/flows` 未被调用。
- [x] **T008** `flow.start("boss"/"zhilian")` 分支同源，或明确废弃并加守卫。验收：D-12；生产源码无第二条自拼请求路径；该分支请求体与单平台逐字段一致。 证据：start("boss"/"zhilian") 与 start("all") 共用同一 buildSearchSubmission/submitSearch；生产源码无第二处 script_params 拼装。
- [x] **T009** 两平台预览结果分别写回各自槽位，规模提示覆盖两条轨。验收：SC-011；两轨 `planned_pages` 都参与提示。 证据：`useDiscoveryParallelFlow.spec.ts`「writes each platform scope preview back to its own slot (SC-011)」；`useDiscoveryState.spec.ts`「scopePreviewTotalPages 取两轨 planned_pages 合计」；`useModeWarnings.spec.ts`（3 passed）。
- [x] **T010** `cross_platform_dedupe` 与单平台读同一开关函数，补等效值验收。验收：SC-002 独立项；开/关两种取值下，单平台冻结进 AI run 的 `execution_params.cross_platform_dedupe` 与双平台冻结进 AI run 的值相等，且对结果剔除行为的影响一致。 证据：`discoverySubmission.spec.ts`「reads the same cross-platform dedupe switch in both modes (SC-002)」：两模式导入同一 `crossPlatformDedupeEnabled`，单平台写 /api/ai-screen、双平台写 /api/execute-search。

## Phase C — 终态与结果来源

- [x] **T011** 重构 `ai_screen_task.py` 中「`frozen_flow_id` 且 `conclusion==failed`」分支：有岗位时按单平台路径保存结果轮，并绑定到该轨且保持轨道 `failed`；零岗位时保留 `flow_result_empty` 兜底。验收：失败但有已判定岗位时 `result_run_id` 已绑定、轨道仍为 `failed`；失败零岗位时走 `flow_result_empty`；partial/unverifiable 仍发布结果；不得让 `complete_flow_track` 把失败轨改写成 `done`。 证据：`tests.test_b096_final_review.B096FinalWorkerReviewTests.test_failed_ai_with_jobs_saves_result_round_but_keeps_track_failed`、`test_failed_ai_with_zero_jobs_uses_flow_result_empty`；`tests.test_b096_flow_service.B096FlowServiceTests.test_mark_result_ready_keeps_a_failed_track_failed_and_binds_its_result` 验证失败轨保持 failed 且绑定结果；后端聚焦合计 154 tests OK。
- [x] **T011b** 在 `store_flow_claims.py` / `flow_service.py` 增加「把结果快照绑定到失败轨但保持 `failed`」的原子写；`mark_result_ready` 区分成功轨（写 `done`）与失败轨（只绑 `result_run_id`，不改状态）。验收：失败轨 `status` 仍为 `failed`、`result_run_id` 已绑定；兄弟轨不动；成功轨仍写 `done`。 证据：`tests.test_b096_flow_service.B096FlowServiceTests.test_mark_result_ready_keeps_a_failed_track_failed_and_binds_its_result` 断言失败轨仍 failed、结果绑定、兄弟轨 queued，投影 `result_status=done`；`tests.test_b096_round2_review` 11 tests OK。
- [x] **T012** `store_flow_results.py` **保留**「失败轨 `screen_run_id` 的 `screening_results` 投影」与「抓取岗位兜底」两段（按语义锚点定位，不按旧行号），并按 B-04 第 2 条固化。验收：失败轨投影两组回归继续通过；已判定岗位场景 `message` 为空、按已判定分桶；仅抓取岗位场景标注「未完成 AI 筛选」。 证据：`tests.test_b096_flow_store` 的 `test_flow_results_keep_scraped_jobs_visible_when_failed_track_has_no_ai_snapshot` 与 `test_flow_results_project_ai_verdicts_from_failed_track_screen_run`；`tests.test_b096_flow_api` 失败轨投影 200（`message` 为「未完成 AI 筛选」）。
- [x] **T013** 把 `result_status` 派生收敛为一个后端函数：`store_flow_results.py` 的 track payload 与 `/api/latest-pipeline-result` 共用，按 Plan §4.2 契约派生。验收：`done`/`partial`/`scraped_only`/`missing`/`unknown` 五值都有用例；永不返回 `null`；结果轮被删或归属不匹配时降级为 `unknown`，不得 500；单平台与双平台同一轮状态一致。 证据：`tests.test_b096_flow_store.B096FlowStoreTests.test_result_status_covers_all_five_values_and_is_never_null`、`test_result_status_degrades_to_unknown_for_a_missing_result_round`、`test_result_status_degrades_to_unknown_when_owned_by_another_profile`；`derive_result_status` 同时被 track payload 与 `/api/latest-pipeline-result` 使用。
- [x] **T014** `useDiscoveryResults` 结果状态改读 `result_status`，不再用 `track.status` 推导 partial/完成；单平台路径复用同一后端派生函数（Plan C7）。验收：partial 轮显示「完成，但有待确认」；失败轨 `missing` 不被当成彻底完成；单平台与双平台同一轮状态一致。 证据：`useDiscoveryResults.spec.ts`「reads the backend result_status instead of deriving from track.status」「falls back to unknown when the payload has no result_status」「does not promote a missing result round to the completed 03 panel」；`npx vitest run src/composables/__tests__/useDiscoveryResults.spec.ts`（38 passed）。
- [x] **T015** `useDiscoveryTasks` 彻底完成/自动开新一轮改读 `result_status`，不再用 `platformStatuses` 推导。验收：partial/`missing`/`unknown` 不自动归档、不自动开新一轮；只有 `done` 才彻底完成。 证据：`useDiscoveryTasks.spec.ts`「result_status=partial/missing/unknown/scraped_only 不得自动归档或开新一轮」（4 组）；74 passed。
- [x] **T016** `useDiscoveryFlowPresentation.trackHasDeliveredResult` 对齐 B-04，`jobs` 与 `dropped` 都算岗位。验收：有结果轮 → 展示；失败轨自己有已判定/已抓取岗位 → 展示；仅 `dropped` 的失败轨 → 展示；零岗位失败轨 → 不展示；活动轨原始岗位不算已交付。 证据：`useDiscoveryFlowPresentation.spec.ts`「只有 dropped 的失败轨也算交付」「失败且零岗位的线不算交付」「绑定结果快照的线算交付…」；79 passed。

## Phase D — 结果来源与导出

- [x] **T017** 新建 `discoveryResultSource.ts`，统一槽位重置与写入。验收：单平台最新结果、历史轮、双平台结果三条路径都引用同一函数对象；无第三处直接写 `resultRunIds`。 证据：`discoveryResultSource.spec.ts` 结构用例「resultRunIds is only rewritten through discoveryResultSource」「job _result_run_id is only stamped by the projection helper」；6 passed。
- [x] **T018** 加载单平台最新结果时写当前平台、清另一平台。验收：SC-005；导出不含另一平台残留。 证据：`useDiscoveryResults.spec.ts`「clears the sibling result source when loading a single-platform latest result」。
- [x] **T019** 进入历史轮时写当前平台、清另一平台，并同步清 `pipelineResultRunId`。验收：历史导出不串入当前轮另一平台；SC-005。 证据：`useDiscoveryResults.spec.ts`「annotates history-round jobs with that round so recrawl uses the real result run」；`enterHistoryRound` 写当前平台并清另一平台、同步 pipelineResultRunId。
- [x] **T020** 前端导出携带 `profile_id` 与缺失轨信号。验收：缺轨信号能被后端识别；请求 URL 含画像。 证据：`useDiscoveryResults.spec.ts`「exports both track-owned snapshots for a merged Flow result」断言 URL 含 profile_id；前端缺失轨通过 `missing_tracks` 显式发出。
- [x] **T021** `results_api.py` 的 `run_ids` 补 `profile_id` 校验。验收：跨画像导出被拒（404/409）；SC-006。 证据：`tests.test_b096_flow_api.B096FlowApiTests.test_pipeline_export_csv_rejects_a_foreign_profile`（404）。
- [x] **T022** `run_ids` 任一 payload 缺失时显式失败。验收：不再静默返回部分 CSV；SC-006。 证据：`test_pipeline_export_csv_fails_when_one_run_has_no_result_payload`（409）与 `test_pipeline_export_csv_rejects_explicit_missing_track_signal`（409，回传 missing_tracks）。
- [x] **T023** 导出集合与 04 展示集合同源。验收：新轮失败轨有结果轮，已展示岗位可导出；历史存量无结果轮失败轨只读、不提供导出；未展示轨不补入；SC-006。 证据：导出集合取自 resultRunIds（=04 展示的 result_run_id）；历史存量无结果轮失败轨槽位为空、`missing_tracks` 使后端拒绝；见 T020–T022 用例。

## Phase E — 重抓与重试

- [x] **T024** 有结果轮的轨道重抓沿用单平台取数；`source_run_id` 只认该轨结果轮。验收：SC-007；不把 `screen_run_id` 当结果轮；无结果轮时不出重抓入口，历史存量失败轨只读并提示。 证据：`useDiscoveryTasks.spec.ts`「uses the uncertain job's own result run instead of a neighboring platform run」改为结果轮；`useDiscoveryResults.spec.ts` 失败轨 screen_run_id 只作岗位显示来源、槽位为空；DiscoveryView.spec「T513 no source evidence」断言无结果轮不出重抓入口。
- [x] **T025** 核对 D-13：Flow 失败轨重试与单平台重试的页数/条件/快照恢复是否同源。验收：SC-008；新快照保留原页数；一致则补证据，不一致才最小修正。 证据：`tests.test_047_track_retry.RetryHttpRouteTests.test_retry_preserves_frozen_pages_and_conditions_from_the_snapshot`（pages=10、filters、keyword、city 原样保留）；`flow_preflight_recovery.py` 仅缺页数回退 3。
- [x] **T026** 失败轨重试只影响本轨。验收：兄弟轨结果与状态不动；SC-008。 证据：同上用例断言兄弟轨未进入 running；`test_ai_failed_retry_binds_new_screen_run_and_keeps_scrape_and_result`、`test_sibling_track_and_result_untouched` 继续通过（19 tests OK）。

## Phase F — 动作判定、切换守卫与恢复

- [x] **T027** 核对暂停/继续/结束保存/停止是否与单平台同源（同一后端实例级动作 + 同一能力判定）。验收：SC-010 动作矩阵逐格有对照与失败用例；同源补结构证据，不同源才收敛；不为了统一而改 URL。 证据：`tests.test_b096_instance_actions.InstanceActionTests.test_sc010_track_actions_share_the_single_platform_instance_actions`（结构）+ 既有 pause/resume/stop/finish 用例；11 tests OK。
- [x] **T028** 保持未结束禁止切换，守卫必须在 `setDraftPlatform` 之前返回。验收：SC-009；按钮禁用、程序化/键盘路径被拒；被拒绝后 `scrapeTaskId`/`screenTaskId`/`scrapeSnapshot`/`screenSnapshot`/`scopePreview` 全部未变；已收尾失败轮允许切换并按单平台草稿规则重置。 证据：`useDiscoveryFlowCoordinator.spec.ts`「拒绝切换时在 setDraftPlatform 之前返回，且五个现场字段未变」「已收尾的失败轮允许切换，并按草稿规则重置」「源码守卫在 requestDraftPlatform 之前返回」；3 passed；DiscoveryView 平台按钮 `:disabled="scopeLocked"`。
- [x] **T029** 核对 interrupted 的单平台口径并在双平台对齐。验收：SC-012 对照表逐行有证据；展示、能否开新一轮、04 是否保留结果逐条一致。 证据：`useDiscoveryTasks.spec.ts`「interrupted 最新轮不自动开新一轮，改为恢复现场」；既有 DiscoveryView.spec「keeps an interrupted Track row free of any continuation」「B096 keeps the round locked yet unlocks a new round for an interrupted envelope」。
- [x] **T030** 核对刷新恢复：02/03/04 各刷新一次。验收：SC-012 对照表逐行有证据；页面、解锁入口、两轨进度与结果恢复为同一 Flow。 证据：`useDiscoveryTasks.spec.ts`「刷新恢复：已有结果轮时 latest 结果原样接回，不被中断态改写」；DiscoveryView.spec 既有 02/03/04 刷新恢复用例（恢复关键词/城市、暂停刷新留 03、Flow 首屏水合）继续通过。
- [x] **T031** 核对冷启动收场：无本地现场、已收尾、有结果、无问题态的轮次。验收：SC-012 对照表逐行有证据；与单平台自动新一轮口径一致；未结束/失败待处理/有现场不动。 证据：`useDiscoveryTasks.spec.ts` T004d/T027/T028/T029/T030（无历史轮不误触发、完成轮自动新一轮、未完成不重置）；DiscoveryView.spec 冷启动首屏水合与自动新一轮用例。

## Phase G — 验证

- [x] **T032** 前端聚焦测试全绿（共用提交层、结果来源、`useDiscoveryExecution`、ParallelFlow、Results、Tasks、DiscoveryView）。 证据：前端聚焦 10 files / 494 tests passed；前端全量 `npm test` → 78 files / 1665 tests passed。
- [x] **T033** 后端聚焦测试全绿（`test_b096_final_review`、`test_b096_flow_api`、`test_b096_flow_store`、`test_b096_flow_service`、`test_047_track_retry`）。 证据：`tests.test_b096_final_review + tests.test_b096_flow_api + tests.test_b096_flow_store + tests.test_b096_flow_service + tests.test_047_track_retry + tests.test_b096_instance_actions + tests.test_b096_round2_review` 合计 154 tests OK。
- [x] **T034** 整链收敛后跑一次前端全量 + 后端全量。 证据：前端全量 78 files/1665 passed；后端全量 `.\.venv\Scripts\python.exe -m unittest discover -s tests` → Ran 3751 tests，failures=2 errors=6，失败仅 `tests.test_repo_hygiene`（未提交新增文件 + discover 环境下 git 子进程返回 128），非功能失败。
- [x] **T035** `npm run build` 通过。证据：`cd webui; npm run build` → vue-tsc 通过，vite 2307 modules 量级，退出码 0。
- [x] **T036** 真实双平台端到端（用户已授权）：真实账号跑一轮「全部」，与同条件单平台轮按 SC-013 口径对照。
  - 双平台真实轮：Flow `cc8c890494b14196`，画像 `296b32cc038e494a`，条件「AI应用开发 × 东莞 × 10 页」；BOSS 轨 `1dad17540dea4825` 与智联轨 `5ff3837b4c434375` 均 `done/complete`，`scrape_page_progress` 两轨均 10/10 页。
  - 结果轮：BOSS `b813ded1-223c-4c96-ab9b-e47cee09b5c8`（抓 289、已判 94：匹配 31 / 不匹配 63、剔除 195）；智联 `2fef6c3e-07e6-4626-8de2-514a44b9167c`（抓 200、已判 122：匹配 35 / 不匹配 85 / 待确认 2、剔除 78）。智联 `partial` 正常发布，`result_status=partial`，未再写 `flow_result_incomplete`。
  - 同条件单平台真实轮：抓取任务 `5874c9fa09ce4e64924872f64946f605`（10/10 页、276 岗），筛选 `2dcc3beda1984723ad9b5fbc10dfc7f7`，结果快照 `bdd02757-eb29-4d6d-add7-7c2c5100bd2d`（276 岗：匹配 50 / 不匹配 226 / 剔除 0）。
  - 提交参数对照：单平台 `/api/execute-search` 实抓请求体为 `platform=boss`、`script_params={keyword:"AI应用开发", city:["东莞"], filters:{}, pages:10}`、`scope_digest=726d5b44…`、`profile_facts={}`；双平台 BOSS 轨 `submission_snapshot` 的 `script_params` 与 `scope_digest` 逐字段相同，另带 Flow 专属 `flow_id`、`auto_screen*`、`cross_platform_dedupe`。`auto_screen_fields` 的真实对照本轮未覆盖（单平台侧走的是「单独抓取 + 手动 AI 筛选」），该字段一致性由 T001/T004 单测证据承担。
  - 结果来源对照：单平台历史详情读 `bdd02757…` 返回 276 岗；双平台按轨读各自 `result_run_id`，BOSS 94 条已判 + 195 条剔除、智联 122 条已判 + 78 条剔除，未串轨、未跨轮。
  - 04 展示集合 = 导出集合：单平台导出 279 行（表头 + 2 分节 + 276 岗）、双平台导出 492 行（表头 + 2 分节 + 489 岗）；API 返回的每条岗位链接均出现在 CSV，缺失 0。
  - 03 报错与 04 结果互不冒充（真实历史现场）：Flow `a7afd9ed76a548b6` 的 BOSS 轨 `failed`（`flow_result_incomplete`），其 `screen_run_id=7ea56882b6f44099` 仍有 80 匹配 / 205 不匹配 / 6 待确认；历史聚合卡片显示 BOSS「失败 / 共 696 个岗位」、同轮智联「完成 / 384 岗」。该存量失败轨无 `result_run_id`，按 Spec §六保持只读、不提供导出/重抓，符合既定边界。
  - 未结束切换守卫（真实现场）：Flow `0b2fcffba135412a` 运行中，02/03 页「全部/BOSS/智联」三标签均禁用，点击后仍停留「全部」，双轨进度现场可见。
  - `interrupted` 终态：正式库 `flow_tracks` 无 `interrupted` 行，本轮未造真实中断现场；证据为 `tests.test_b096_flow_store` + `tests.test_b096_flow_api` 共 86 tests OK（含「run 先归一为 interrupted、再由 reconcile 对齐轨道」的真实状态转移）。**属测试级证据，不是真实 E2E，不得据此宣称 interrupted 已真机验收。**
  - 范围外观察（不属双平台差异，未修）：历史详情页打开「完成/部分结果」轮时，标签显示为「待筛选 N」；单平台历史轮同样复现，属树干通用展示缺陷，另案处理。

## 覆盖矩阵

| SC | 任务 |
|---|---|
| SC-000 | T000、T000b、T000c |
| SC-001 | T001–T008、T017 |
| SC-002 | T001、T004–T006、T008、T010 |
| SC-003 | T002、T007 |
| SC-004 | T011、T011b、T012–T016、T023、T024 |
| SC-005 | T017–T019 |
| SC-006 | T020–T023 |
| SC-007 | T024 |
| SC-008 | T025、T026 |
| SC-009 | T028 |
| SC-010 | T027 |
| SC-011 | T009 |
| SC-012 | T029–T031 |
| SC-013 | T036（需授权） |

## 完成定义

- SC-001 ~ SC-012 全部有可复现证据。
- SC-004 的五种展示矩阵（结果轮/已判定岗位/仅抓取岗位/零岗位失败/抓取未筛选）各有测试证据。
- V1/V2 哈希复核零 diff。
- SC-013 若未获授权，明确写「未验证」，不冒充。
- `v1/`、`v2/` 正文零改动。
- 不提交、不推送、不发布、不重启。

## V3 起点 V1/V2 内容哈希（T000c 证据）

`git hash-object` 于 2026-12-11 记录；收口时逐条复核必须零 diff。`git diff --stat -- v1 v2` 为空。

```
f3f6731868910f733244e44553837048f62b7de0  specs/046-parallel-platform-flow/v1/data-model.md
3488f009292b623c9ca984a53f96854f2dfc35d2  specs/046-parallel-platform-flow/v1/plan.md
fc7a023990b2f4b4e53fcb1ed7e33656dfc24191  specs/046-parallel-platform-flow/v1/quickstart.md
02b6fe84432c85fadc110c2e78cf418eaad2d77c  specs/046-parallel-platform-flow/v1/research.md
979ae3ce86ec10a7336306f9256711437b58755d  specs/046-parallel-platform-flow/v1/spec.md
7ec7a637f720e1432c0029209b7eafde49e6ea69  specs/046-parallel-platform-flow/v1/tasks.md
aff870357891796157846d565853e6a797672fc7  specs/046-parallel-platform-flow/v1/checklists/requirements.md
46a9671451bdeae9d4806f5b4173f4964634489d  specs/046-parallel-platform-flow/v1/contracts/http-api.md
e03ea53edd19f34b8893986dd1abcb23035fd094  specs/046-parallel-platform-flow/v1/contracts/ui-interaction.md
563a3d5a3349453e2652e5e0f0b006dd36256a5a  specs/046-parallel-platform-flow/v2/data-model.md
7cdd86eafdf949946b6871f4270b2338e0992d3e  specs/046-parallel-platform-flow/v2/plan.md
dc1ef4bd14e80ea26096c6d3c4c412aaeb6302a5  specs/046-parallel-platform-flow/v2/pre-v2-protected.sha256
cea3fa6cf40fe197fbb8cee4608969f22fee94b9  specs/046-parallel-platform-flow/v2/quickstart.md
baf0b19cf25e778028dec97f93c22dcf37980ab2  specs/046-parallel-platform-flow/v2/research.md
54780642232ee21d927fe17b848b07f148ad523b  specs/046-parallel-platform-flow/v2/spec.md
ff021f96fca1a6eed86e16b3f07780fb8c2076b3  specs/046-parallel-platform-flow/v2/tasks.md
590c14df47e0a77fa8bfd7e9859d53b0c58b8fdb  specs/046-parallel-platform-flow/v2/checklists/requirements.md
43b4898d54473aba8c4fc6d7e463e63a0db8b368  specs/046-parallel-platform-flow/v2/contracts/condition-snapshot.md
f00206d112ee2d26052d1d90e41eaf3ba7199698  specs/046-parallel-platform-flow/v2/contracts/filter-mapping.md
eaacd4932c2ef9840fd3023b71b72c80094f5a22  specs/046-parallel-platform-flow/v2/contracts/flow-presentation.md
```
