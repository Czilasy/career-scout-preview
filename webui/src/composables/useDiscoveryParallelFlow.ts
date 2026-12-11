import { computed, getCurrentInstance, onBeforeUnmount, onMounted, reactive, ref, type Ref } from "vue";
import type { ConditionSnapshotV2, FrozenSearchScope, LocationCondition, Platform, PlatformFilterSchema, PlatformFilterValues, UnifiedFilterValues } from "../types";
import { apiRequest, errorMessage } from "../api";
import {
  crossPlatformDedupeEnabled,
  type OneClickFilterGroup,
} from "../components/OneClickScreenDialog.vue";
import { ACTIVE_TRACK_STATUSES, TERMINAL_TRACK_STATUSES, platformLabel } from "../discovery";
import { buildSearchSubmission, preflightSearchSubmission, previewSearchScope, submitSearch, type DiscoveryRequest } from "./discoverySubmission";
import {
  applyUnifiedToPlatforms,
  applyUnifiedFieldToPlatforms,
  buildConditionSnapshot,
  normalizePlatformValues,
  normalizeUnifiedValues,
  projectResumeSemantic,
  resolveMappedValues,
  validateConditionSnapshot,
  UNIFIED_FILTER_FIELDS,
} from "../parallelFilterMapping";
import type { FlowResultProjectionTrack } from "./useDiscoveryFlowPresentation";
import { useFlowOperationEpoch } from "./useFlowOperationEpoch";

export type ParallelSelection = "all" | Platform;

export interface ParallelTrackState {
  id: string;
  flow_id: string;
  platform: Platform;
  scrape_run_id?: string | null;
  screen_run_id?: string | null;
  result_run_id?: string | null;
  confirmed_filters_snapshot?: Record<string, unknown> | ConditionSnapshotV2;
  submission_snapshot?: {
    script_params?: Record<string, unknown>;
    scope_digest?: string;
    auto_screen?: boolean;
    auto_screen_fields?: Record<string, unknown>;
    auto_screen_profile?: string;
    auto_screen_facts?: Record<string, unknown>;
    profile_summary?: string;
    profile_facts?: Record<string, unknown>;
    cross_platform_dedupe?: boolean;
  } | null;
  status: string;
  stage: string;
  error_code?: string | null;
  reason?: string | null;
  [key: string]: unknown;
}

type ApiTaskSnapshot = Record<string, unknown>;

export interface FlowResultsProjection {
  flow_id?: string;
  profile_id?: string;
  selection?: ParallelSelection;
  status?: string;
  tracks?: FlowResultProjectionTrack[];
  jobs?: Array<Record<string, unknown>>;
  screened_count?: number;
  [key: string]: unknown;
}

export interface ParallelFlowState {
  id: string;
  profile_id: string;
  selection: ParallelSelection;
  status?: string;
  tracks: ParallelTrackState[];
  [key: string]: unknown;
}

const UNFINISHED_ROUND_FLOW_STATUSES = new Set(["queued", "running", "paused", "interrupted"]);
// 活体 worker 的词汇只有一份，落在树干阶段卡口径（排队中 / 运行中）。
const LIVE_WORKER_FLOW_STATUSES = new Set<string>(ACTIVE_TRACK_STATUSES);
// SPEC 046 FR-015 + v2「状态词表」：开新一轮闸门只锁「还能推进」的三种状态——
// 排队中 / 运行中 / 已暂停；已中断没有活体 worker，唯一出路就是开新一轮，必须放行。
const NEW_ROUND_LOCKING_FLOW_STATUSES = new Set(["queued", "running", "paused"]);

/** 本轮是否仍然锁住「开始新一轮」：外壳或任一轨道处于排队/运行/暂停。 */
function flowLocksNewRound(flow: ParallelFlowState | null | undefined): boolean {
  return Boolean(
    flow && (
      NEW_ROUND_LOCKING_FLOW_STATUSES.has(String(flow.status || ""))
      || flow.tracks.some((track) => NEW_ROUND_LOCKING_FLOW_STATUSES.has(String(track.status || "")))
    ),
  );
}

/**
 * 轮次谓词真正读的两份状态：流程外壳 + 各轨道。参数面收窄到这两份，是为了让轨道现场的
 * 呈现层引用同一份判定，而不是把上面那份清单再抄一遍（状态所有权：清单只许这一处）。
 */
export interface ParallelRoundStatuses {
  status?: string;
  tracks: Array<{ status?: string }>;
}

/**
 * A Flow owns the round while either its envelope or one of its Tracks is
 * active.  The envelope check matters during the short queued/running window
 * in which the server has not materialized Track rows yet.
 *
 * 这是「本轮还没结束」的谓词（锁范围、锁提交新任务），不是「现在有活体任务在跑」；
 * 判活一律用 flowHasLiveWorker。
 */
export function hasUnfinishedParallelRound(flow: ParallelRoundStatuses | null | undefined): boolean {
  return Boolean(
    flow && (
      UNFINISHED_ROUND_FLOW_STATUSES.has(String(flow.status || ""))
      || flow.tracks.some((track) => UNFINISHED_ROUND_FLOW_STATUSES.has(String(track.status || "")))
    ),
  );
}

/**
 * 本轮此刻是否真的有 worker 在跑：只有「排队中 / 运行中」算活体。
 *
 * 「已中断」「已暂停」说的是同一件事的另一半——这一轮还没结束（继续锁住本轮范围、
 * 不给改平台、不给提交新任务），但没有任何活体任务在跑。判活（是否允许占用 02/03
 * 实时画面、是否拒绝把本轮结果交给 04）必须用这个谓词，不能用 hasUnfinishedParallelRound，
 * 否则一条被服务重启打断的流程会把结果页永久关在门外。
 */
export function flowHasLiveWorker(flow: ParallelFlowState | null | undefined): boolean {
  return Boolean(
    flow && (
      LIVE_WORKER_FLOW_STATUSES.has(String(flow.status || ""))
      || flow.tracks.some((track) => LIVE_WORKER_FLOW_STATUSES.has(String(track.status || "")))
    ),
  );
}

/**
 * 轨道行动作的唯一落点表（046 D-03）：界面上能出现在轨道行里的动作 kind，
 * 必须在这张表里有非空落点；表里没有的 kind 轨道行就不许渲染（见 screenFlow 的
 * deriveTrackActionBar 与 ParallelPlatformProgress 的接线），否则就是一颗假按钮。
 * 轨道没有「开始 AI 筛选」和重抓这两个出口——那两条属于整轮入口与重抓面板。
 *
 * 树干不认识任何平台，也不新造端点：kind 只落到后端既有的三种轨道操作上，
 * 「终止本轨」就是这条线的 stop。
 */
export type TrackActionKind =
  | "pause" | "pause-scrape" | "continue" | "continue-scrape" | "cancel"
  | "retry-track";

export const TRACK_ACTION_OPERATIONS: Readonly<Record<TrackActionKind, "pause" | "resume" | "stop" | "retry">> = {
  pause: "pause",
  "pause-scrape": "pause",
  continue: "resume",
  "continue-scrape": "resume",
  cancel: "stop",
  // 047 C2：failed 单轨重试是独立动作，不复用 resume（resume 只走暂停恢复）。
  "retry-track": "retry",
};

/**
 * The server may have created a Flow after the user has already switched
 * profiles.  That Flow is real durable state, but it must never be presented
 * as the newly selected profile's active Flow.  Keep the created payload on a
 * distinct error so the caller can expose it instead of silently dropping it.
 */
export class ParallelFlowStartStaleError extends Error {
  readonly code = "FLOW_START_STALE" as const;

  constructor(
    readonly profileId: string,
    readonly flow: ParallelFlowState,
  ) {
    super("流程启动意图已过期，旧画像流程已创建");
    this.name = "ParallelFlowStartStaleError";
  }
}

export function isParallelFlowStartStaleError(error: unknown): error is ParallelFlowStartStaleError {
  return Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "FLOW_START_STALE");
}

type ApiRequest = typeof apiRequest;

/**
 * 动作失败原因的用户可读口径：后端已给中文原因时原样使用；只剩内部机器码
 * （error_code / 异常名 / 字段名）时回落到中文兜底，不把内部码递到界面上。
 */
function readableActionReason(reason: unknown, fallback: string): string {
  const message = errorMessage(reason, fallback);
  return /[\u4e00-\u9fff]/.test(message) ? message : fallback;
}

interface ParallelFlowOptions {
  profileId: string | Ref<string | null | undefined> | (() => string | null | undefined);
  request?: ApiRequest;
  pollIntervalMs?: number;
  /**
   * 轨道动作被拒绝时的一次性用户提示出口（文案 = 平台名 + 用户可读原因）。
   * 本 composable 不认识通知通道，由装配处接到界面；一次主动操作至多回调一次。
   */
  onActionError?: (message: string) => void;
  onScopePreview?: (platform: Platform, preview: FrozenSearchScope) => void;
}

type ConditionSource = "uninitialized" | "resume" | "restored" | "edited";

interface PrepareDialogOptions {
  isCurrent?: () => boolean;
}


interface ParallelSearchContext {
  keywords: string[];
  cities: string[];
  locations: Partial<Record<Platform, LocationCondition[]>>;
  pages?: number;
  profileSummary?: string;
  profileFacts?: Record<string, unknown>;
  selection?: ParallelSelection;
  resumeSemantic?: Record<string, unknown> | null;
}

interface FrozenParallelScope {
  digest: string;
  pages: number;
}

export function useDiscoveryParallelFlow(options: ParallelFlowOptions) {
  const request = options.request || apiRequest;
  function currentProfileId(): string {
    const source = options.profileId;
    const value = typeof source === "function"
      ? source()
      : source && typeof source === "object" && "value" in source
        ? source.value
        : source;
    return String(value || "").trim();
  }
  let observedProfileId = currentProfileId();
  let profileGeneration = 0;
  function profileSnapshot(): { id: string; generation: number } {
    const id = currentProfileId();
    if (id !== observedProfileId) {
      observedProfileId = id;
      profileGeneration += 1;
    }
    return { id, generation: profileGeneration };
  }
  function isCurrentProfile(profileId: string, generation: number): boolean {
    const current = profileSnapshot();
    return current.id === profileId && current.generation === generation;
  }
  // 047 C4：操作代次绑定 profile/flow/track/run；动作开始使旧 GET 失效。
  const operationEpoch = useFlowOperationEpoch();
  const flow = ref<ParallelFlowState | null>(null);
  const loading = ref(false);
  const operatingPlatform = ref<Platform | null>(null);
  // 047 复核 P1：忙态按动作归属。后启动的动作接管忙态；过期动作的 finally
  // 只能清自己那一份，不能把新动作的忙态或兄弟轨道的忙态一起清掉。
  // refresh 会自增它自己的读取代次，因此动作过期判定使用独立的动作代次：
  // 只有新的动作开始才推进它。
  let activeActionOwner: object | null = null;
  let actionGeneration = 0;
  function claimActionOwner(): object {
    const owner = {};
    activeActionOwner = owner;
    return owner;
  }
  function ownsActionBusy(owner: object): boolean {
    return activeActionOwner === owner;
  }
  const error = ref("");
  // A failed read leaves the last known Flow available for context, but it is
  // no longer safe to mutate.  Consumers use this bit to keep the old view
  // read-only until an authoritative refresh succeeds.
  const stale = ref(false);
  const platformValues = reactive<Record<Platform, PlatformFilterValues>>({
    boss: {},
    zhilian: {},
  });
  const unifiedValues = reactive<UnifiedFilterValues>({
    salary: [], experience: [], degree: [], industry: [], scale: [], recruiter_activity: [],
  });
  const polling = ref(false);
  const available = ref(false);
  const platformGroups = reactive<Partial<Record<Platform, OneClickFilterGroup[]>>>({
    boss: [],
    zhilian: [],
  });
  const platformSchemas = reactive<Partial<Record<Platform, PlatformFilterSchema>>>({
    boss: undefined,
    zhilian: undefined,
  });
  const searchContext = ref<ParallelSearchContext | null>(null);
  // Resume semantic projection is a one-time initializer. Once a V2 snapshot
  // or a user edit has supplied condition state, reopening the dialog must not
  // derive a fresh platform draft from the old resume semantic.
  const conditionSource = ref<ConditionSource>("uninitialized");

  // 提交前门禁：只有 prepareDialog 真正写入了搜索上下文，才允许启动 Flow。
  // 否则 start() 会建出一条没有任何搜索参数的空 Flow。
  const hasSearchContext = computed(() => Boolean(searchContext.value));

  const flowResultsCache = new Map<string, { flow: ParallelFlowState | null; promise: Promise<FlowResultsProjection | null> }>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let refreshGeneration = 0;
  let prepareGeneration = 0;
  const dismissedFlowIds = new Map<string, string>();

  function isDismissedFlow(candidate: ParallelFlowState | null): boolean {
    if (!candidate) return false;
    const profileId = currentProfileId();
    if (!dismissedFlowIds.has(profileId)) {
      let dismissedId = "";
      try {
        dismissedId = sessionStorage.getItem(`career-scout-dismissed-flow:${profileId}`) || "";
      } catch { /* Keep the new-round boundary in memory when storage is unavailable. */ }
      dismissedFlowIds.set(profileId, dismissedId);
    }
    return candidate.id === dismissedFlowIds.get(profileId);
  }

  function resetForNewRound(): void {
    const profileId = currentProfileId();
    const previousFlowId = flow.value?.id;
    if (profileId && previousFlowId) {
      dismissedFlowIds.set(profileId, previousFlowId);
      try {
        sessionStorage.setItem(`career-scout-dismissed-flow:${profileId}`, previousFlowId);
      } catch { /* The in-memory boundary still prevents old Flow reattachment. */ }
    }
    refreshGeneration += 1;
    prepareGeneration += 1;
    operationEpoch.invalidate();
    flowResultsCache.clear();
    clearPreviewedScopes();
    restore(null);
  }

  const tracks = computed(() => ({
    boss: flow.value?.tracks.find((track) => track.platform === "boss") || null,
    zhilian: flow.value?.tracks.find((track) => track.platform === "zhilian") || null,
  }));
  const trackList = computed(() => Object.values(tracks.value).filter(Boolean) as ParallelTrackState[]);

  function isFlowOwnedScrapeTask(taskId: string): boolean {
    const current = flow.value;
    return Boolean(
      taskId
      && current?.profile_id === currentProfileId()
      && current.tracks.some((track) => track.scrape_run_id === taskId),
    );
  }

  async function getFlowTaskCancellationPlan() {
    await refresh();
    const current = flow.value;
    if (!current && !stale.value) return null;
    const ownedIds = (current?.tracks || []).flatMap(track =>
      [track.scrape_run_id, track.screen_run_id].filter((id): id is string => Boolean(id)));
    const targetIds = (current?.tracks || [])
      .filter(track => !TERMINAL_TRACK_STATUSES.includes(track.status))
      .map(track => track.screen_run_id || track.scrape_run_id || "")
      .filter(Boolean);
    return { ownedIds, targetIds, stale: stale.value };
  }

  const hasUnfinishedRound = computed(() => hasUnfinishedParallelRound(flow.value));
  // 本轮未结束（hasUnfinishedRound）与此刻有活体 worker（hasLiveWorker）是两件事：
  // 前者锁范围与提交，后者才决定实时画面与结果接回。
  const hasLiveWorker = computed(() => flowHasLiveWorker(flow.value));

  // FR-015：任一平台运行或暂停时不得开始新一轮；「已中断」不在锁定清单里——
  // 词表明确它没有活体 worker，唯一出路是开新一轮，这一条不许回退。
  const newRoundLocked = computed(() => flowLocksNewRound(flow.value));
  const canStartNewRound = computed(() => !stale.value && !newRoundLocked.value);
  // 挡住时的原因分层沿用树干 scopeLockReason 口径（useDiscoveryState.ts 821-829）：
  // 还有排队/运行在说「进行中」，只剩暂停才说「已暂停」，不新写一套文案。
  const newRoundBlockReason = computed(() => {
    if (!newRoundLocked.value) return "";
    const statuses = [
      String(flow.value?.status || ""),
      ...(flow.value?.tracks || []).map((track) => String(track.status || "")),
    ];
    return statuses.some((status) => status === "queued" || status === "running")
      ? "任务进行中，平台已锁定"
      : "任务已暂停，平台已锁定";
  });

  // 已中断的 Flow 没有必须留在页面上的活体 worker：reset 走取消契约把 durable
  // run ids 送掉、关掉旧 Track，再开新一轮。已暂停则按 FR-015 锁住——worker 还在
  // 内存里等处理，出路是就地继续或「结束并保存 / 放弃本轮」收口，收口成终态后本闸
  // 自然解锁。排队/运行同样锁住，reset 路径在服务端还会再验一次。
  const canResetNewRound = computed(() => {
    if (stale.value || !flow.value) return !stale.value;
    return !newRoundLocked.value;
  });

  function clearFlowStatus(): void {
    stale.value = false;
    error.value = "";
  }

  function clearFlowError(): void {
    // Mode changes may leave a stale Flow in place for read-only context.  Do
    // not unlock it here; only an authoritative refresh may clear `stale`.
    error.value = "";
  }

  function markFlowReadFailure(reason: unknown): void {
    stale.value = true;
    error.value = errorMessage(reason, "流程状态读取失败");
  }

  function setPlatformFilters(
    platform: Platform,
    values: Record<string, string[]>,
  ) {
    platformValues[platform] = normalizePlatformValues(platform, values);
    conditionSource.value = "edited";
  }

  function setUnifiedFilters(field: keyof UnifiedFilterValues, values: string[]) {
    if (!UNIFIED_FILTER_FIELDS.includes(field)) return;
    const next = applyUnifiedFieldToPlatforms(field, values, platformValues, platformSchemas);
    unifiedValues[field] = normalizeUnifiedValues({ [field]: values })[field];
    platformValues.boss = next.boss;
    platformValues.zhilian = next.zhilian;
    conditionSource.value = "edited";
  }

  function createConditionSnapshot(
    finalValues: Partial<Record<Platform, PlatformFilterValues>> = platformValues,
  ): ConditionSnapshotV2 {
    return buildConditionSnapshot(unifiedValues, finalValues, platformSchemas);
  }

  function restoreConditionSnapshot(snapshot: ConditionSnapshotV2): void {
    const validated = validateConditionSnapshot(snapshot);
    Object.assign(unifiedValues, validated.unifiedValues);
    for (const platform of ["boss", "zhilian"] as const) {
      platformValues[platform] = {
        ...(validated.platformValues[platform] || {}),
      };
    }
    conditionSource.value = "restored";
  }

  function resetConditionState(): void {
    prepareGeneration += 1;
    clearPreviewedScopes();
    for (const field of UNIFIED_FILTER_FIELDS) unifiedValues[field] = [];
    platformValues.boss = {};
    platformValues.zhilian = {};
    searchContext.value = null;
    conditionSource.value = "uninitialized";
  }

  function clearPolling() {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    polling.value = false;
  }

  function groupsFromSchema(response: unknown): OneClickFilterGroup[] {
    const fields = (response as { fields?: unknown } | null)?.fields;
    if (!Array.isArray(fields)) return [];
    return fields
      .filter((field): field is {
        key: string;
        label: string;
        multiple?: boolean;
        options?: unknown[];
      } => Boolean(field && typeof field === "object" && typeof (field as { key?: unknown }).key === "string"))
      .map((field) => {
        const options = Array.isArray(field.options) ? field.options : [];
        const sentinel = options.find((item) => {
          const option = item as { value?: unknown; label?: unknown };
          return option.value === "0" || option.label === "不限" || option.label === "全部";
        }) as { value?: unknown; label?: unknown } | undefined;
        return {
          key: field.key,
          label: field.label,
          multiple: field.multiple !== false,
          sentinel: sentinel
            ? { label: String(sentinel.label || "不限"), code: String(sentinel.value || "0") }
            : null,
          options: options
            .map((item) => item as { value?: unknown; label?: unknown })
            .filter((item) => item.value != null && item.label != null)
            .filter((item) => !sentinel || String(item.value) !== String(sentinel.value))
            .map((item) => [String(item.label), String(item.value)] as [string, string]),
        };
      })
      .filter((group) => group.options.length || group.sentinel);
  }

  async function loadPlatformGroups() {
    await Promise.all(([
      "boss",
      "zhilian",
    ] as Platform[]).map(async (platform) => {
      try {
        const response = await request<unknown>(
          `/api/filter-labels?platform=${encodeURIComponent(platform)}`,
        );
        if (response && typeof response === "object" && Array.isArray((response as { fields?: unknown }).fields)) {
          platformSchemas[platform] = response as PlatformFilterSchema;
        } else {
          delete platformSchemas[platform];
        }
        platformGroups[platform] = groupsFromSchema(response);
      } catch {
        delete platformSchemas[platform];
        platformGroups[platform] = [];
      }
    }));
    return platformGroups;
  }

  function syncDrafts(values: Partial<Record<Platform, Record<string, string[]>>>) {
    for (const platform of ["boss", "zhilian"] as Platform[]) {
      if (values[platform]) setPlatformFilters(platform, values[platform] || {});
    }
  }

  // 规模提示要在提交前就算对：对话框准备时把两轨范围各预览一次并写回
  // 各自槽位；start() 只要参数没变就直接复用，不重复请求。
  const previewedScopes = new Map<Platform, FrozenParallelScope>();
  let previewedScopeKey = "";

  function scopePreviewKey(context: ParallelSearchContext): string {
    try {
      return JSON.stringify({
        profileId: currentProfileId(),
        keywords: context.keywords || [],
        cities: context.cities || [],
        locations: context.locations || {},
        pages: Number(context.pages ?? 3) || 3,
      });
    } catch {
      return "unserializable";
    }
  }

  function clearPreviewedScopes(): void {
    previewedScopes.clear();
    previewedScopeKey = "";
  }

  async function previewScopes(
    context: ParallelSearchContext,
    platforms: Platform[],
  ): Promise<Map<Platform, FrozenParallelScope>> {
    const pages = Number(context.pages ?? 3) || 3;
    const settled = await Promise.allSettled(platforms.map(async (platform) => [
      platform,
      await previewSearchScope({
        platform,
        keywords: context.keywords || [],
        cities: context.cities || [],
        locations: context.locations[platform] || [],
        pages,
      }, request as DiscoveryRequest),
    ] as const));
    const scopes = new Map<Platform, FrozenParallelScope>();
    for (const item of settled) {
      if (item.status !== "fulfilled") continue;
      const [platform, scope] = item.value;
      const entry = {
        digest: scope.scope_digest,
        pages: scope.pages_per_combination || pages,
      };
      scopes.set(platform, entry);
      previewedScopes.set(platform, entry);
      options.onScopePreview?.(platform, scope);
    }
    previewedScopeKey = scopes.size === platforms.length ? scopePreviewKey(context) : "";
    return scopes;
  }

  async function prepareDialog(
    values: Partial<Record<Platform, Record<string, string[]>>> = {},
    context?: ParallelSearchContext,
    options: PrepareDialogOptions = {},
  ) {
    const generation = ++prepareGeneration;
    const profile = profileSnapshot();
    const expectedRefreshGeneration = refreshGeneration + 1;
    const isCurrentPreparation = () => Boolean(
      profile.id
      && generation === prepareGeneration
      && refreshGeneration === expectedRefreshGeneration
      && isCurrentProfile(profile.id, profile.generation)
      && (!options.isCurrent || options.isCurrent()),
    );
    await Promise.allSettled([refresh({ isCurrent: isCurrentPreparation }), loadPlatformGroups()]);
    if (!isCurrentPreparation()) {
      return platformGroups;
    }
    searchContext.value = context || null;
    if (context?.selection === "all") {
      if (conditionSource.value === "uninitialized" && context.resumeSemantic) {
        const projected = projectResumeSemantic(context.resumeSemantic, platformSchemas);
        Object.assign(unifiedValues, projected.unifiedValues);
        platformValues.boss = projected.platformValues.boss;
        platformValues.zhilian = projected.platformValues.zhilian;
        conditionSource.value = "resume";
      }
    } else {
      syncDrafts(values);
    }
    if (context?.selection === "all") {
      // 预览失败不在这里报错：交给 start() 同一条链去报真实原因。
      // 只有影响范围的输入变了才重预览，画像文本等无关输入不重复请求。
      const previewKey = scopePreviewKey(context);
      const alreadyPreviewed = previewedScopeKey === previewKey
        && (["boss", "zhilian"] as Platform[]).every((platform) => previewedScopes.has(platform));
      if (!alreadyPreviewed) await previewScopes(context, ["boss", "zhilian"]);
    }
    return platformGroups;
  }

  async function refresh(options: { isCurrent?: () => boolean } = {}) {
    const profile = profileSnapshot();
    const generation = ++refreshGeneration;
    const profileId = profile.id;
    if (!profileId) return null;
    const epoch = operationEpoch.begin({ profileId });
    try {
      const response = await request<{ flow?: ParallelFlowState | null }>(
        `/api/flows/current?profile_id=${encodeURIComponent(profileId)}`,
      );
      if (generation !== refreshGeneration || !isCurrentProfile(profileId, profile.generation)
        || !operationEpoch.isCurrent({ profileId }, epoch)
        || options.isCurrent && !options.isCurrent()) return flow.value;
      const restoredFlow = isDismissedFlow(response.flow || null) ? null : response.flow || null;
      await hydrateTrackSnapshots(restoredFlow, profileId);
      if (generation !== refreshGeneration || !isCurrentProfile(profileId, profile.generation)
        || !operationEpoch.isCurrent({ profileId }, epoch)
        || options.isCurrent && !options.isCurrent()) {
        return flow.value;
      }
      // Publish the Track envelope and both stage snapshots as one version.
      // A failed/stale hydration preserves the previous trusted scene.
      available.value = true;
      flow.value = restoredFlow;
      if (!hasUnfinishedRound.value) clearPolling();
      clearFlowStatus();
      return flow.value;
    } catch (reason: unknown) {
      const belongsToCurrentAttempt = generation === refreshGeneration
        && isCurrentProfile(profileId, profile.generation)
        && operationEpoch.isCurrent({ profileId }, epoch)
        && (!options.isCurrent || options.isCurrent());
      if (!belongsToCurrentAttempt) {
        // 过期请求的失败属于旧身份/旧代次：不标 stale、不写旧错误，也不把
        // 旧失败抛给调用方（轮询的 catch 同样会因此保持静默）。
        return flow.value;
      }
      markFlowReadFailure(reason);
      throw reason;
    }
  }

  async function hydrateTrackSnapshots(targetFlow: ParallelFlowState | null, profileId: string) {
    if (!profileId) return;
    const runs = (targetFlow?.tracks || []).flatMap((track) => {
      const entries: Array<{ key: string; runId: string; trackId: string }> = [];
      for (const field of ["scrape_run_id", "screen_run_id"] as const) {
        const runId = track[field];
        if (runId) entries.push({ key: `${runId}:snapshot`, runId: String(runId), trackId: track.id });
      }
      return entries;
    });
    if (!runs.length) return;
    await Promise.all(runs.map(async (entry) => {
      const snapshot = await request<ApiTaskSnapshot>(`/api/task-state/${encodeURIComponent(entry.runId)}?profile_id=${encodeURIComponent(profileId)}`);
      const track = targetFlow?.tracks.find((item) => item.id === entry.trackId);
      if (track) track[entry.key] = snapshot;
    }));
  }

  async function fetchTaskState(runId: string): Promise<ApiTaskSnapshot | null> {
    const profileId = currentProfileId();
    if (!runId || !profileId) return null;
    return request<ApiTaskSnapshot>(
      `/api/task-state/${encodeURIComponent(runId)}?profile_id=${encodeURIComponent(profileId)}`,
    );
  }

  async function fetchFlowResults(flowId?: string): Promise<FlowResultsProjection | null> {
    const id = String(flowId || flow.value?.id || "").trim();
    const profileId = currentProfileId();
    if (!id || !profileId) return null;
    const cached = flowResultsCache.get(id);
    if (cached?.flow === flow.value) return cached.promise;
    const promise = request<{ results?: FlowResultsProjection }>(
      `/api/flows/${encodeURIComponent(id)}/results?profile_id=${encodeURIComponent(profileId)}`,
    ).then((response) => response.results || null);
    const entry = { flow: flow.value, promise };
    flowResultsCache.set(id, entry);
    void promise.catch(() => {
      if (flowResultsCache.get(id) === entry) flowResultsCache.delete(id);
    });
    return promise;
  }

  /**
   * 装轮询定时器：装之前先无条件补一次权威读（`/api/flows/current`）。
   *
   * 冷启动与刷新恢复是本项目反复出问题的路径：本地手上的那份载荷只可能是
   * 上一次读的副本，隔多久都可能已经过期。宁可多发一次读、让服务端那一份
   * 立刻覆盖本地，也不许把本地猜测当成现场挂满一个轮询周期。
   */
  function startPolling() {
    clearPolling();
    polling.value = true;
    void refresh().catch((reason: unknown) => {
      if (!error.value) error.value = errorMessage(reason, "流程状态读取失败");
    });
    pollTimer = setInterval(() => {
      void refresh().catch((reason: unknown) => {
        if (!error.value) error.value = errorMessage(reason, "流程状态读取失败");
      });
    }, Math.max(250, options.pollIntervalMs || 2000));
  }
  async function start(
    selection: ParallelSelection = "all",
    startKey?: string,
    overrides?: { snapshot?: ConditionSnapshotV2 },
  ) {
    if (loading.value) throw new Error("流程启动中");
    const profile = profileSnapshot();
    const platforms: Platform[] = selection === "all" ? ["boss", "zhilian"] : [selection];
    const profileId = profile.id;
    if (!profileId) throw new Error("当前画像不可用");
    if (!canStartNewRound.value) {
      throw new Error("当前流程仍在运行或暂停");
    }
    loading.value = true;
    error.value = "";
    try {
      const context = searchContext.value;
      if (context) {
        const preflight = await preflightSearchSubmission({
          platforms,
          keywords: context.keywords || [],
          cities: context.cities || [],
          profileSummary: context.profileSummary || "",
          profileConfirmed: true,
          platformEnabled: Object.fromEntries(platforms.map((platform) => [
            platform,
            platformSchemas[platform]?.enabled_for_new_tasks !== false,
          ])),
        }, request as DiscoveryRequest);
        if (!preflight.ok) throw new Error(preflight.message || "无法开始本轮");
      }
      let scopeByPlatform = new Map<Platform, FrozenParallelScope>();
      if (context) {
        const reusable = previewedScopeKey === scopePreviewKey(context)
          && platforms.every((platform) => previewedScopes.has(platform));
        scopeByPlatform = reusable
          ? new Map(platforms.map((platform) => [platform, previewedScopes.get(platform)!]))
          : await previewScopes(context, platforms);
        const missing = platforms.filter((platform) => !scopeByPlatform.has(platform));
        if (missing.length) {
          throw new Error("搜索范围校验失败，请重新确认后再试");
        }
      }
      const crossPlatformDedupe = crossPlatformDedupeEnabled();
      const frozenSnapshot = selection === "all"
        ? (overrides?.snapshot ? validateConditionSnapshot(overrides.snapshot) : createConditionSnapshot())
        : null;
      if (frozenSnapshot) {
        for (const platform of platforms) {
          setPlatformFilters(platform, frozenSnapshot.platformValues[platform] || {});
        }
      }
      const response = await request<{ flow: ParallelFlowState }>("/api/flows", {
        method: "POST",
        json: {
          profile_id: profileId,
          selection,
          start_key: startKey,
          confirmed_filters: Object.fromEntries(
            platforms.map((platform) => [platform, selection === "all"
              ? frozenSnapshot
              : platformValues[platform]]),
          ),
        },
      });
      if (!isCurrentProfile(profileId, profile.generation)) {
        throw new ParallelFlowStartStaleError(profileId, response.flow);
      }
      flow.value = response.flow;
      if (context) {
        await Promise.all(platforms.map(async (platform) => {
          if (!isCurrentProfile(profileId, profile.generation)) return;
          const frozenScope = scopeByPlatform.get(platform);
          if (!frozenScope) return;
          try {
            await submitSearch(buildSearchSubmission({
              platform,
              flowId: response.flow.id,
              profileId,
              keywords: context.keywords || [],
              cities: context.cities || [],
              locations: context.locations[platform] || [],
              pages: frozenScope.pages,
              scopeDigest: frozenScope.digest,
              profileSummary: context.profileSummary || "",
              profileFacts: context.profileFacts || {},
              autoScreen: true,
              autoScreenFields: selection === "all"
                ? frozenSnapshot?.platformValues[platform] || {}
                : platformValues[platform],
              autoScreenProfile: context.profileSummary || "",
              autoScreenFacts: context.profileFacts || {},
              crossPlatformDedupe,
            }), request as DiscoveryRequest);
          } catch (reason: unknown) {
            error.value = `${platformLabel(platform)}：${errorMessage(
              reason,
              "平台任务提交失败",
            )}`;
          }
        }));
        if (!isCurrentProfile(profileId, profile.generation)) {
          if (flow.value === response.flow) flow.value = null;
          throw new ParallelFlowStartStaleError(profileId, response.flow);
        }
        await refresh();
      }
      if (!isCurrentProfile(profileId, profile.generation)) {
        if (flow.value === response.flow) flow.value = null;
        throw new ParallelFlowStartStaleError(profileId, response.flow);
      }
      startPolling();
      return flow.value;
    } catch (reason: unknown) {
      error.value = errorMessage(reason, "流程启动失败");
      throw reason;
    } finally {
      loading.value = false;
    }
  }
  async function operate(platform: Platform, action: "pause" | "resume" | "stop", target?: { runId: string; mode?: "immediate" | "graceful" }) {
    if (!flow.value) throw new Error("当前没有流程");
    const profileId = currentProfileId();
    if (!profileId) throw new Error("当前画像不可用");
    if (stale.value) {
      const message = error.value || "流程状态暂不可确认，当前仅可查看";
      throw new Error(message);
    }
    operatingPlatform.value = platform;
    error.value = "";
    const actionOwner = claimActionOwner();
    const actionEpoch = ++actionGeneration;
    const flowId = flow.value.id;
    const epoch = operationEpoch.begin({
      profileId, flowId, platform, runId: target?.runId || "",
    });
    try {
      const response = await request<{ flow: ParallelFlowState }>(
        `/api/flows/${encodeURIComponent(flowId)}/tracks/${platform}/${action}`,
        {
          method: "POST",
          json: { profile_id: profileId, ...(target ? { expected_run_id: target.runId, mode: target.mode || "graceful" } : {}) },
        },
      );
      if (!operationEpoch.isCurrent({ profileId, flowId }, epoch)
          || currentProfileId() !== profileId) {
        return flow.value;
      }
      flow.value = response.flow;
      return flow.value;
    } catch (reason: unknown) {
      const ownsFailure = actionEpoch === actionGeneration
        && currentProfileId() === profileId
        && (!flow.value || flow.value.id === flowId);
      if (!ownsFailure) {
        // 过期动作的失败不得污染当前状态：不提示、不写 error、不标 stale。
        throw reason;
      }
      const actionError = errorMessage(reason, "流程操作失败");
      // 动作被拒绝先给用户一句话提示（pause / resume / stop 同一条路径），
      // 再补权威状态；异常继续上抛，调用方保留原有失败处理。
      options.onActionError?.(`${platformLabel(platform)}：${readableActionReason(reason, "流程操作失败")}`);
      try {
        await refresh();
        // The action error remains useful even when the authoritative refresh
        // succeeds: the user still needs to know why the action was rejected.
        if (actionEpoch === actionGeneration) error.value = actionError;
      } catch (refreshReason: unknown) {
        if (actionEpoch === actionGeneration) {
          // Preserve both facts when neither the action nor the follow-up read
          // can establish the server's authoritative state.
          stale.value = true;
          error.value = `${actionError}；状态刷新失败：${errorMessage(refreshReason, "流程状态读取失败")}`;
        }
      }
      throw reason;
    } finally {
      if (ownsActionBusy(actionOwner)) {
        activeActionOwner = null;
        operatingPlatform.value = null;
      }
    }
  }

  /**
   * 轨道行上传来的动作出口：只查模块作用域那张唯一落点表 TRACK_ACTION_OPERATIONS。
   * 表里的 kind 打到它对应的那一个后端操作；表外的 kind 不发请求、也不冒充做成了什么。
   */
  /**
   * 047 C2：请求失败轨道的单轨重试。身份与代次与 operate 同一套守卫；
   * 携带精确 expected_run_id/expected_updated_at（空 run 合法但不省略校验）。
   */
  async function retryTrack(platform: Platform, target: { runId: string; updatedAt?: string; trackId?: string }) {
    if (!flow.value) throw new Error("当前没有流程");
    const profileId = currentProfileId();
    if (!profileId) throw new Error("当前画像不可用");
    if (stale.value) {
      throw new Error(error.value || "流程状态暂不可确认，当前仅可查看");
    }
    const flowId = flow.value.id;
    operatingPlatform.value = platform;
    error.value = "";
    const actionOwner = claimActionOwner();
    const actionEpoch = ++actionGeneration;
    const epoch = operationEpoch.begin({ profileId, flowId, platform, runId: target.runId });
    try {
      const response = await request<{ flow: ParallelFlowState }>(
        `/api/flows/${encodeURIComponent(flowId)}/tracks/${platform}/retry`,
        {
          method: "POST",
          json: {
            profile_id: profileId,
            // C2 请求契约：精确轨道/版本身份一律随请求发；空串表示该字段没有值，不等于省略校验。
            expected_track_id: target.trackId || "",
            expected_run_id: target.runId,
            expected_updated_at: target.updatedAt || "",
          },
        },
      );
      if (!operationEpoch.isCurrent({ profileId, flowId }, epoch)
          || currentProfileId() !== profileId) {
        return flow.value;
      }
      flow.value = response.flow;
      // 已经停止轮询的失败外壳需要在新尝试开始后继续读权威状态；
      // 已在轮询时不再重复补读。
      if (hasUnfinishedRound.value && !polling.value) startPolling();
      return flow.value;
    } catch (reason: unknown) {
      const ownsFailure = actionEpoch === actionGeneration
        && currentProfileId() === profileId
        && (!flow.value || flow.value.id === flowId);
      if (!ownsFailure) {
        throw reason;
      }
      const actionError = errorMessage(reason, "重试失败");
      options.onActionError?.(`${platformLabel(platform)}：${readableActionReason(reason, "重试失败")}`);
      try {
        await refresh();
        if (actionEpoch === actionGeneration) error.value = actionError;
      } catch (refreshReason: unknown) {
        if (actionEpoch === actionGeneration) {
          stale.value = true;
          error.value = `${actionError}；状态刷新失败：${errorMessage(refreshReason, "流程状态读取失败")}`;
        }
      }
      throw reason;
    } finally {
      if (ownsActionBusy(actionOwner)) {
        activeActionOwner = null;
        operatingPlatform.value = null;
      }
    }
  }

  async function operateTrack(platform: Platform, action: TrackActionKind, target?: { runId?: string; updatedAt?: string }) {
    const operation = TRACK_ACTION_OPERATIONS[action];
    if (!operation) return null;
    if (operation === "retry") {
      const track = tracks.value[platform];
      const runId = String(target?.runId || track?.screen_run_id || track?.scrape_run_id || "");
      return retryTrack(platform, {
        runId, updatedAt: target?.updatedAt, trackId: String(track?.id || ""),
      });
    }
    if (operation === "pause" || operation === "resume" || operation === "stop") {
      return operate(platform, operation, target?.runId ? { runId: target.runId } : undefined);
    }
    return null;
  }

  function restore(next: ParallelFlowState | null) {
    clearPolling();
    try {
      if (next && (!Array.isArray(next.tracks) || next.tracks.some((track) => !track || typeof track !== "object"))) {
        throw new Error("流程恢复失败：流程轨道数据无效");
      }
      if (isDismissedFlow(next)) next = null;
      flow.value = next;
      if (next?.selection === "all") {
        let restoredSnapshot = false;
        for (const platform of ["boss", "zhilian"] as Platform[]) {
          const track = next.tracks.find((item) => item.platform === platform);
          const snapshot = track?.confirmed_filters_snapshot;
          if (!restoredSnapshot && snapshot && typeof snapshot === "object"
              && (snapshot as Record<string, unknown>).snapshotVersion === 2) {
            try {
              restoreConditionSnapshot(snapshot as ConditionSnapshotV2);
              restoredSnapshot = true;
            } catch {
              // Preserve the existing V1 fallback below for malformed legacy data.
            }
          }
          if (!restoredSnapshot && snapshot && typeof snapshot === "object") {
            setPlatformFilters(platform, snapshot as PlatformFilterValues);
          } else if (snapshot && typeof snapshot === "object") {
            // V2 snapshot was restored from the complete envelope above.
          }
        }
      }
      const hasUnfinishedTrackRow = Boolean(next?.tracks.some((track) =>
        UNFINISHED_ROUND_FLOW_STATUSES.has(String(track.status || "")),
      ));
      if (hasUnfinishedParallelRound(next) && (!next?.tracks.length || hasUnfinishedTrackRow)) {
        startPolling();
      }
      clearFlowStatus();
    } catch (reason: unknown) {
      stale.value = true;
      const detail = errorMessage(reason, "流程恢复失败");
      error.value = detail.includes("流程恢复失败") ? detail : `流程恢复失败：${detail}`;
    }
  }

  if (getCurrentInstance()) onBeforeUnmount(clearPolling);

  return {
    flow,
    tracks,
    trackList,
    loading,
    operatingPlatform,
    error,
    stale,
    polling,
    available,
    platformGroups,
    platformSchemas,
    platformValues,
    unifiedValues,
    hasUnfinishedRound,
    hasLiveWorker,
    newRoundLocked,
    canStartNewRound,
    hasSearchContext,
    canResetNewRound,
    newRoundBlockReason,
    clearFlowError,
    setPlatformFilters,
    setUnifiedFilters,
    createConditionSnapshot,
    restoreConditionSnapshot,
    resetConditionState,
    refresh,
    operationEpoch,
    fetchTaskState,
    fetchFlowResults,
    loadPlatformGroups,
    prepareDialog,
    syncDrafts,
    startPolling,
    clearPolling,
    start,
    operate,
    retryTrack,
    operateTrack,
    isFlowOwnedScrapeTask,
    getFlowTaskCancellationPlan,
    resetForNewRound,
    restore,
  };
}

interface ParallelFlowRecoveryDeps {
  parallelFlow: {
    refresh: (options?: { isCurrent?: () => boolean }) => Promise<ParallelFlowState | null>;
    restore: (next: ParallelFlowState | null) => void;
  };
  parallelMode: Ref<boolean>;
  requestDraftPlatform: (platform: Exclude<ParallelSelection, "all">) => unknown;
  loadAdvancedSettings: () => unknown;
  loadFilterLabels: () => unknown;
  loadCityCatalog: () => unknown;
  restoreRunningTask: () => Promise<unknown>;
  restoreSaved02State: (options?: { preserveResult?: boolean }) => unknown;
  maybeAutoStartNewRound: () => unknown;
  /**
   * 冷启动收场（复用「开始新一轮」同一条链）：本地没有任何本轮现场、恢复到的却是
   * 已收尾带结果的旧轮时调用。刷新、未结束的轮、失败待处理的轮都不走这里。
   */
  collapseFinishedRoundOnColdStart?: () => unknown;
  scrapeBusy: Ref<boolean>;
  screenBusy: Ref<boolean>;
  recrawlBusy: Ref<boolean>;
  /**
   * The coordinator's intent generation.  Initial recovery is allowed to
   * apply only while this value is unchanged; a user's mode choice therefore
   * invalidates a late response before it can restore a stale Flow.
   */
  getRecoveryIntent?: () => number;
}

export function registerDiscoveryParallelRecovery(deps: ParallelFlowRecoveryDeps) {
  onMounted(() => {
    const recoveryIntent = deps.getRecoveryIntent?.();
    const isCurrentRecovery = () => recoveryIntent === undefined
      || deps.getRecoveryIntent?.() === recoveryIntent;
    // Hydrate the current Flow before legacy task recovery.  The latter may
    // otherwise see a completed Flow-owned scrape as a legacy auto-screen
    // source during the first mount and submit a duplicate /api/ai-screen.
    const flowReady = deps.parallelFlow.refresh({ isCurrent: isCurrentRecovery }).then((restoredFlow) => {
      if (!isCurrentRecovery()) return "stale" as const;
      // Refresh mutates the controller before returning. For a terminal
      // all-platform Flow, restore a fresh object so the result cache observes
      // the second authoritative read used to settle terminal projections.
      const flowToApply = restoredFlow && restoredFlow.selection === "all"
        && restoredFlow.status === "done"
        ? { ...restoredFlow, tracks: restoredFlow.tracks.map((track) => ({ ...track })) }
        : restoredFlow;
      deps.parallelFlow.restore(flowToApply);
      if (!flowToApply) return "empty" as const;
      if (flowToApply.selection === "all") {
        deps.parallelMode.value = true;
        return "flow" as const;
      }
      deps.parallelMode.value = false;
      deps.requestDraftPlatform(flowToApply.selection);
      return "flow" as const;
    }).catch(() => {
      // 首帧默认“全部”保持不变；仅明确恢复到单平台时才切换视图。
      return "error" as const;
    });
    void deps.loadAdvancedSettings();
    void deps.loadFilterLabels();
    void deps.loadCityCatalog();
    void flowReady.then(async (status) => {
      try {
        // A successful Flow response may still carry a legacy task snapshot
        // needed by the existing progress panel.  It is safe to hydrate that
        // snapshot only after a successful authoritative read; errors/stale
        // responses never enter this branch.  Automatic new-round recovery is
        // kept stricter below and requires Flow=null.
        if ((status === "empty" || status === "flow") && isCurrentRecovery()) {
          await deps.restoreRunningTask();
          if (!isCurrentRecovery()) return;
        }
      } finally {
        if (!isCurrentRecovery()) return;
        deps.restoreSaved02State({ preserveResult: status === "flow" });
        // Only an authoritative current Flow=null result opens the legacy
        // recovery/new-round path. Error and stale responses stay read-only.
        if (status === "empty" && isCurrentRecovery()
          && !deps.scrapeBusy.value && !deps.screenBusy.value && !deps.recrawlBusy.value) {
          void deps.maybeAutoStartNewRound();
        }
        if (status === "flow" && isCurrentRecovery()
          && !deps.scrapeBusy.value && !deps.screenBusy.value && !deps.recrawlBusy.value) {
          // 冷启动打开：上一轮已收尾且带结果时，由协调器决定是否收场（刷新/未结束/失败待处理不动）。
          void deps.collapseFinishedRoundOnColdStart?.();
        }
      }
    }).catch(() => {
      // Legacy recovery reports its own visible state; never turn a rejected
      // legacy restore into another automatic recovery attempt here.
    });
  });
}
