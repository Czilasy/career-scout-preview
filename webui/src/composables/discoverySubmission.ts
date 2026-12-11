import { apiRequest } from "../api";
import { buildSearchScriptParams, stripNationwideCities } from "../discovery";
import type { FrozenSearchScope, LocationCondition, Platform } from "../types";

export type DiscoveryRequest = <T>(path: string, options?: { method?: string; json?: unknown }) => Promise<T>;

export interface SearchSubmissionInput {
  platform: Platform;
  flowId?: string;
  keywords: string[];
  cities: string[];
  locations: LocationCondition[];
  pages?: number;
  filters?: Record<string, unknown>;
  scopeDigest: string;
  profileSummary?: string;
  profileFacts?: Record<string, unknown>;
  autoScreen?: boolean;
  autoScreenFields?: Record<string, unknown>;
  autoScreenProfile?: string;
  autoScreenFacts?: Record<string, unknown>;
  crossPlatformDedupe?: boolean;
  profileId: string;
}

export interface ScopePreviewInput {
  platform: Platform;
  keywords: string[];
  cities: string[];
  locations: LocationCondition[];
  pages?: number;
}

const DEFAULT_PAGES = 3;

export function normalizeSubmissionPages(pages?: number): number {
  const parsed = Number(pages ?? DEFAULT_PAGES);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_PAGES;
}

/**
 * The single request-body builder for /api/execute-search.  Both the direct
 * single-platform path and the Flow start path must call this function so the
 * script params, scope digest, profile facts and auto-screen fields cannot
 * drift apart again.
 */
export function buildSearchSubmission(input: SearchSubmissionInput): Record<string, unknown> {
  const pages = normalizeSubmissionPages(input.pages);
  const scriptParams = {
    ...buildSearchScriptParams(input.keywords, input.cities, input.locations),
    filters: input.filters || {},
    pages,
  };
  const body: Record<string, unknown> = {
    platform: input.platform,
    profile_id: input.profileId,
    script_params: scriptParams,
    scope_digest: input.scopeDigest,
    profile_summary: input.profileSummary || "",
    profile_facts: input.profileFacts || {},
  };
  if (input.flowId) body.flow_id = input.flowId;
  if (input.autoScreen) {
    body.auto_screen = true;
    body.auto_screen_fields = input.autoScreenFields || {};
    body.auto_screen_profile = input.autoScreenProfile || input.profileSummary || "";
    body.auto_screen_facts = input.autoScreenFacts || input.profileFacts || {};
  }
  if (typeof input.crossPlatformDedupe === "boolean") {
    body.cross_platform_dedupe = input.crossPlatformDedupe;
  }
  return body;
}

/** The single /api/search-scope/preview call site. */
export async function previewSearchScope(
  input: ScopePreviewInput,
  request: DiscoveryRequest = apiRequest,
): Promise<FrozenSearchScope> {
  const pages = normalizeSubmissionPages(input.pages);
  const cities = stripNationwideCities(input.cities || []);
  const response = await request<{ ok?: boolean; scope?: FrozenSearchScope }>(
    "/api/search-scope/preview",
    {
      method: "POST",
      json: {
        platform: input.platform,
        keywords: input.keywords || [],
        scope_kind: cities.length ? "cities" : "nationwide",
        cities,
        ...(input.locations?.length ? { locations: input.locations } : {}),
        pages_per_combination: pages,
      },
    },
  );
  const scope = response?.scope;
  if (!response?.ok || !scope?.scope_digest) {
    throw new Error("搜索范围摘要缺失，请重新校验搜索范围");
  }
  return { ...scope, pages_per_combination: scope.pages_per_combination || pages };
}

export interface PreflightInput {
  platforms: Platform[];
  keywords: string[];
  cities: string[];
  profileSummary?: string;
  profileConfirmed?: boolean;
  platformEnabled?: Partial<Record<Platform, boolean>>;
  notify?: (message: string, level?: "warning" | "error") => void;
}

/**
 * The single account-pool / profile / availability gate.  It runs before any
 * Flow is created.  National-scope confirmation is owned by the shared one
 * click entry, so this function reports it instead of inventing a second dialog.
 */
export async function preflightSearchSubmission(
  input: PreflightInput,
  request: DiscoveryRequest = apiRequest,
): Promise<{ ok: boolean; reason?: string; message?: string; requiresNationalConfirmation?: boolean }> {
  if (!input.keywords.some((item) => String(item || "").trim())) {
    return { ok: false, reason: "keyword", message: "请确认至少一个关键词" };
  }
  const disabled = (input.platforms || []).find((platform) => input.platformEnabled?.[platform] === false);
  if (disabled) {
    return { ok: false, reason: "platform_unavailable", message: "所选平台当前不可用，请检查平台状态" };
  }
  if (input.profileConfirmed === false) {
    return { ok: false, reason: "profile_unconfirmed", message: "请先确认简历画像后再开始" };
  }
  try {
    const data = await request<{ accounts?: Array<{ pool?: { selected: boolean } }> }>(
      "/api/browser-accounts",
    );
    const accounts = data.accounts;
    if (!Array.isArray(accounts)) return { ok: true };
    const anySelected = accounts.some((account) => account.pool?.selected ?? true);
    if (!anySelected) {
      return { ok: false, reason: "account_pool", message: "请至少勾选一个账号参与轮询后再开抓" };
    }
  } catch {
    // 读取异常不阻断，由后端同一门禁兜底（与单平台既有口径一致）。
  }
  return { ok: true };
}

/** The single /api/execute-search call site. */
export async function submitSearch(
  body: Record<string, unknown>,
  request: DiscoveryRequest = apiRequest,
): Promise<{ task_id: string }> {
  return request<{ task_id: string }>("/api/execute-search", { method: "POST", json: body });
}
