# Implementation Plan: B096 V3 聚合层回归单平台业务

**Spec**: `./spec.md`
**Branch**: `main`（不建分支）
**Date**: 2026-12-11
**Rev**: 3（按两轮独立审查回改）

## 0. 一句话

把「全部」层降级为纯聚合器：启动、提交、范围预览、动作能力判定、终态、结果来源、导出、重抓、失败轨重试全部与单平台共用同一份业务函数；删掉聚合层自造的判定与取数，但保留失败轨已持久化岗位的既有展示能力。

## 1. 架构定位

### 1.1 唯一允许的形状

```
UI 入口（DiscoveryView）
   ├── 单平台：useDiscoveryExecution ─┐
   └── 全部：useDiscoveryParallelFlow ┤
                                      ↓
              共用提交层（新增）webui/src/composables/discoverySubmission.ts
              - buildSearchSubmission()      参数拼装（唯一）
              - preflightSearchSubmission()  账号池/可用性/画像确认（唯一）
              - previewSearchScope()         唯一 preview 调用点
              - submitSearch()               唯一 execute-search 调用点
                                      ↓
              共用结果来源层（新增）webui/src/composables/discoveryResultSource.ts
              - resetResultRunIds()          唯一槽位重置
              - setResultRunId()             唯一槽位写入
              - annotateResultRunSource()    唯一岗位来源标注（导出/重抓共用）
                                      ↓
              后端结果投影（现有）webui/store_flow_results.py
              - result_status                唯一结果轮状态派生
              - 失败轨自己的 screening_results / scrape_run_jobs 投影（保留）
                                      ↓
              Flow 托管账本（仅记录）
              flows / flow_tracks
```

- 两个共用层都是**新增文件**，不是「在注释里说共用」。
- 单平台与「全部」只是调用方；调用方不得再自己拼请求、自己派生结果状态、自己写槽位。
- Flow 账本只记录身份与阶段，不做业务判断。
- 平台专属（抓取脚本、字段适配）继续留在树枝。

### 1.2 不允许的形状

- 聚合层自行拼装 `/api/execute-search` 请求体。
- 聚合层自行请求 `/api/search-scope/preview`。
- 聚合层自行决定结果取 `result_run_id` 还是 `screen_run_id`。
- 聚合层自行用轨道状态推导结果状态。
- 聚合层为失败轨发明结果来源；但该轨自己已落库的岗位必须展示（Spec B-04 第 2 条）。

## 2. 允许修改 / 禁止修改

### 2.1 新增文件

| 文件 | 作用 | 预计行数 |
|---|---|---|
| `webui/src/composables/discoverySubmission.ts` | 共用提交层（参数/预检/预览/提交） | 150-220 |
| `webui/src/composables/__tests__/discoverySubmission.spec.ts` | 结构检查：引用相等 + 请求体逐字段断言 | 180-260 |
| `webui/src/composables/discoveryResultSource.ts` | 结果槽位与岗位来源的唯一写入 helper | 80-140 |
| `webui/src/composables/__tests__/discoveryResultSource.spec.ts` | 槽位隔离与来源标注回归 | 120-180 |

### 2.2 允许修改（产品代码）

| 文件 | 改动性质 |
|---|---|
| `webui/src/composables/useDiscoveryExecution.ts` | 改为调用共用提交层与共用结果来源层，单平台行为不变 |
| `webui/src/composables/useDiscoveryParallelFlow.ts` | 删除自造提交与 `freezeSearchScope`，改调共用层；`pages ?? 1` 统一为 3 |
| `webui/src/composables/useDiscoveryFlowCoordinator.ts` | 接入共用预检；切换守卫保留 |
| `webui/src/composables/useDiscoveryResults.ts` | 结果状态改读 `result_status`；槽位改调 helper；导出带 `profile_id` 与缺失信号 |
| `webui/src/composables/useDiscoveryTasks.ts` | 彻底完成判定改读结果轮状态 |
| `webui/src/composables/useDiscoveryFlowPresentation.ts` | 04 解锁判据对齐 B-04（保留失败轨已有岗位） |
| `webui/src/views/DiscoveryView.vue` | 仅接线，不改展示结构 |
| `webui/runners/ai_screen_task.py` | 重构 Flow 失败分支：有岗位时落结果并绑定到失败轨（保持 `failed`）；零岗位保留 `flow_result_empty` |
| `webui/store_flow_results.py` | 保留失败轨投影；payload 增加 `result_status` |
| `webui/store_flow_claims.py` | 新增/扩展「绑定结果到失败轨但不改状态」的原子写 |
| `webui/flow_service.py` | `mark_result_ready` 支持失败轨绑定结果，保持 `failed` |
| `webui/results_api.py` | `run_ids` 补画像校验；缺结果显式失败；不静默部分导出 |
| `webui/flow_track_recovery.py`、`webui/flow_submission_service.py`、`webui/flow_preflight_recovery.py` | 仅当 D-13 核对发现与单平台口径不一致时最小改动 |

### 2.3 允许修改（测试）

| 文件 | 改动性质 |
|---|---|
| `tests/test_b096_flow_store.py` | 保留并扩展失败轨投影回归；新增 `result_status` 契约用例 |
| `tests/test_b096_flow_api.py` | 导出画像/缺轨用例 |
| `tests/test_b096_final_review.py` | 终态与 04 展示口径 |
| `tests/test_047_track_retry.py` | 仅补页数/条件保留断言，不改既有行为 |
| `webui/src/composables/__tests__/useDiscoveryParallelFlow.spec.ts` | 请求体逐字段、切换守卫 |
| `webui/src/composables/__tests__/useDiscoveryResults.spec.ts` | 槽位隔离、`result_status`、导出信号 |
| `webui/src/composables/__tests__/useDiscoveryTasks.spec.ts` | 彻底完成判定 |
| `webui/src/views/__tests__/DiscoveryView.spec.ts` | 平台切换按钮与第 3 页现场 |

### 2.4 允许修改（文档）

| 文件 | 改动性质 |
|---|---|
| `specs/046-parallel-platform-flow/INDEX.md` | 只改「当前版本」指针指向 v3，不改历史段落（已完成） |

### 2.5 禁止修改

- `specs/046-parallel-platform-flow/v1/**`、`v2/**` 正文
- 结果页组件与样式（分桶、排序、阅读现场）
- 数据库结构、历史数据
- 版本号、发布文件
- 用户工作区里与本次无关的未提交改动（`tests/test_scrape_only*.py`、`webui/store_scrape_only_mixin.py`、`webui/src/views/__tests__/DiscoveryScrapeOnly.spec.ts`）

### 2.6 文件规模红线

Python ≤ 800 行，Vue ≤ 1200 行。超限文件不得新增逻辑；改动优先净减少。

## 3. 实施顺序

### Phase A — 新建共用提交层（阻断后续）

- A1 新建 `discoverySubmission.ts`，实现 `buildSearchSubmission`：输出单平台现有 `buildSearchScriptParams` 的全部字段，加 `pages`，缺省 3。
- A2 实现 `preflightSearchSubmission`：账号池、平台可用性、画像确认、全国范围确认统一入口。
- A3 实现 `previewSearchScope`：唯一 preview 调用点，缺省页数 3。
- A4 实现 `submitSearch`：唯一 execute-search 调用点。
- A5 先用 characterization 测试冻结单平台现有请求体（字段、值、顺序无关），再让单平台 `startScrape` 改调 A1-A4；单平台行为零差异。
- A6 用 `git hash-object` 记录 V3 起点时 `v1/**`、`v2/**` 的内容哈希清单，收口时复核；V1/V2 只读，任何 diff 都阻断。

### Phase B — 聚合层接入

- B1 `useDiscoveryParallelFlow.start` 删除自造请求体与 `freezeSearchScope`，改调 A1-A4。
- B2 预检前移到创建 Flow 之前；失败则不建 Flow。
- B3 `flow.start("boss"/"zhilian")` 分支同源，或明确废弃并加守卫（D-12）。
- B4 两平台预览结果分别写回各自槽位；规模提示取两轨合计（SC-011）。
- B5 `cross_platform_dedupe` 与单平台读同一个开关函数；补「开/关两态」等效值验收（SC-002 独立项）：同一轮同一平台，单平台在 `/api/ai-screen` 携带的值与双平台在 `/api/execute-search` 携带的值必须相等，且对结果剔除行为的影响一致。

### Phase C — 终态与结果来源

- C1 `ai_screen_task.py` 重构「`frozen_flow_id` 且 `conclusion=='failed'`」分支：有岗位时按单平台路径 `save_finished_round` 落结果轮，再把结果绑定到该轨且**保持轨道 `failed`**；零岗位时保留 `flow_result_empty` 兜底。不得简单删除分支后让 `complete_flow_track` 把轨道写成 `done`。
- C2 `store_flow_results.py` **保留**「失败轨 `screen_run_id` 的 `screening_results` 投影」与「抓取岗位兜底」两段（按语义锚点定位，不按旧行号）；按 B-04 第 2 条固化。
- C3 `store_flow_results.py` payload 增加 `result_status`，按 §4.2 契约派生。
- C4 `useDiscoveryResults` 结果状态改读 `result_status`，不再用 `track.status` 判断 partial/完成。
- C5 `useDiscoveryTasks` 彻底完成/自动开新一轮改读 `result_status`；`missing`/`unknown` 一律不算彻底完成。
- C6 `useDiscoveryFlowPresentation.trackHasDeliveredResult` 对齐 B-04：有结果轮、或该轨自己有 `jobs` 或 `dropped` 且非活动态，即算可展示。
- C7 单平台结果也必须有同一 `result_status` 来源：后端把派生逻辑收敛为一个函数，`/api/latest-pipeline-result` 与 Flow track payload 共用；前端不得为单平台另写一套完成度判定。

### Phase D — 结果来源与导出

- D1 新建 `discoveryResultSource.ts`；单平台最新结果、历史轮、双平台结果三条路径都经它写槽位。
- D2 加载单平台最新结果时写当前平台、清另一平台；进入历史轮同样写当前、清另一。历史存量失败轨无结果轮时只读展示，不加入导出/重抓来源。
- D3 前端导出携带 `profile_id` 与缺失轨信号。
- D4 `results_api.py` 的 `run_ids` 补 `profile_id`；任一 payload 缺失显式失败（409/404），不静默部分导出。
- D5 导出集合与 04 展示集合同源：失败轨已展示岗位必须可导出；未展示轨不得补入。

### Phase E — 重抓与重试

- E1 有结果轮的轨道重抓沿用单平台取数；`source_run_id` 只认该轨结果轮，不把 `screen_run_id` 当结果轮。
- E2 核对 D-13：Flow 失败轨重试与单平台重试的页数/条件/快照恢复是否同源；不一致则最小修正，一致则补证据。
- E3 失败轨重试后只影响本轨；兄弟轨结果与状态不动。

### Phase F — 动作判定、切换守卫与恢复

- F1 核对暂停/继续/结束保存/停止：双轨是否复用单平台同一后端实例级动作与能力判定；同源则补结构证据，不同源则收敛。
- F2 保持未结束禁止切换；守卫必须在 `setDraftPlatform` 之前返回。验收：被拒绝的切换后 `scrapeTaskId`/`screenTaskId`/`scrapeSnapshot`/`screenSnapshot`/`scopePreview` 全部未变。已收尾失败轮允许切换，按单平台草稿规则重置。
- F3 补 interrupted / 刷新恢复 / 冷启动核对与验收（SC-012），以单平台为准逐条比对。

## 4. 关键设计决策

### 4.1 为什么不给轨道加 `partial`

轨道是托管账本记录单元，不是业务状态机。`complete_flow_track` 写 `done` 是正确的，不改。修的是前端「用轨道状态当结果状态」。

### 4.2 `result_status` 契约（唯一定义）

`store_flow_results.py` 在每条 track payload 中输出 `result_status`，取值只能是：

| 值 | 条件 | 前端语义 |
|---|---|---|
| `done` | `result_run_id` 存在，对应 `screening_runs.status` ∈ {`done`,`succeeded`} | 彻底完成 |
| `partial` | `result_run_id` 存在，状态 = `partial` | 完成，但有待确认 |
| `scraped_only` | `result_run_id` 存在，状态 = `scraped_only` | 已抓取，未筛选 |
| `missing` | 无 `result_run_id` | 未彻底完成；04 是否展示另按 B-04 判断 |
| `unknown` | 有 `result_run_id` 但行不存在/画像或平台不匹配 | 未彻底完成；不得当成完成 |

- 永不返回 `null`。
- `missing`/`unknown` 一律不得触发自动归档或自动开新一轮。
- 失败轨只有 `screen_run_id` 时 `result_status=missing`，但 B-04 第 2 条仍可让它进 04；两者不冲突。
- `result_status` 只回答「结果轮完成度」，不回答「04 是否展示」。

### 4.3 结果轮状态怎么到前端

在 `store_flow_results.py` 的 track payload 中增加 `result_status`（由 `result_run_id` 查 `screening_runs.status` 得到），前端只读该字段。不改数据库结构；不新增接口；不逐轨发额外请求。

### 4.4 「有岗位就展示」与「一码归一码」

- 有没有可展示岗位 → 看该轨自己的 `result_run_id` / `screen_run_id` / `scrape_run_id`（B-04）。
- 这条线是否失败 → 看任务/轨道状态。
- 04 显示条件是「该平台自己有可展示岗位」，不是「该平台没失败」。
- 失败标注与结果展示同时存在，互不替代。

### 4.5 结构检查怎么落地

- 主检查：两条路径在测试中命中同一个 mock 函数对象（引用相等）。
- 辅检查：生产源码扫描，`/api/execute-search` 与 `/api/search-scope/preview` 各只有一处字符串；扫描范围排除 `__tests__`、`*.spec.ts`、`tests/`、mock/fixture。
- 结果状态：断言前端不存在 `track.status` → partial/完成 的推导路径；只读 `result_status`。

## 5. 验收与门禁

| 层级 | 内容 | 阻断 |
|---|---|---|
| 结构 | SC-001 | 是 |
| 接口 | SC-002 ~ SC-012 | 是 |
| 前端聚焦 | 相关 spec | 是 |
| 后端聚焦 | `test_b096_*`、`test_047_track_retry` | 是 |
| 前端构建 | `npm run build` | 是 |
| 真实双平台 | SC-013 | 待授权；不阻断代码收口，但不得宣称验收通过 |

开发期只跑聚焦：

```
webui:  npm test -- <直接相关测试路径>
python: uv run python -m unittest tests.test_b096_final_review tests.test_b096_flow_api tests.test_b096_flow_store tests.test_047_track_retry
```

整条交付链收敛后跑一次后端全量与前端全量，再构建。

## 6. 风险

| 风险 | 说明 | 对策 |
|---|---|---|
| 抽函数改变单平台行为 | 单平台已验收 | Phase A 先 characterization 冻结，再纯重构；单平台回归必须全绿 |
| 删 Flow 提前 return 后报错路径变化 | 失败轨开始保存结果轮 | 「失败但有结果」「失败但有已判定岗位」「失败零岗位」三组接口测试 |
| 改 `trackHasDeliveredResult` 影响 04 解锁 | 可能锁死或误开 | 以 B-04 四条判据逐场景测试；`jobs` 与 `dropped` 都算岗位 |
| 结果槽位清空影响历史浏览 | 历史轮只读 | 进入历史时写当前、清另一；补串轮测试 |
| `result_status` 空值被当完成 | 自动归档误触发 | 契约固定 `missing`/`unknown`；前端显式排除；结果轮缺失/归属不匹配降级为 `unknown` 不抛 500 |
| 结构检查误伤 | 字符串扫描脆弱 | 以引用相等为主，扫描为辅；范围排除测试与 mock |
| D-13 结论过度 | 现有证据只支持核对 | 先核对再改；一致则补证据，不一致才收敛 |

## 7. 不做

- 不改结果页视觉与交互。
- 不改跨平台去重策略（属 B106）。
- 不改数据库结构或回写历史数据。
- 不提交、不推送、不发布、不重启。
