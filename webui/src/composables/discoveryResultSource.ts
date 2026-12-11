import type { JobItem, Platform } from "../types";

export type ResultRunSlots = Record<Platform, string>;

export function emptyResultRunSlots(): ResultRunSlots {
  return { boss: "", zhilian: "" };
}

/** Reset both result-source slots; the only allowed full reset. */
export function resetResultRunIds(target: ResultRunSlots): void {
  target.boss = "";
  target.zhilian = "";
}

/**
 * Write one platform slot and optionally clear the sibling. Single-platform
 * and history loads must never leave a stale sibling run behind.
 */
export function setResultRunId(
  target: ResultRunSlots,
  platform: Platform,
  runId: string,
  options: { clearOthers?: boolean } = {},
): void {
  if (options.clearOthers) resetResultRunIds(target);
  target[platform] = String(runId || "").trim();
}

/** The single place that stamps the owning result round onto a job. */
export function annotateResultRunSource(
  job: JobItem | Record<string, unknown>,
  runId: string,
): void {
  if (job && typeof job === "object") {
    (job as Record<string, unknown>)._result_run_id = String(runId || "").trim();
  }
}

/** True when a platform's displayed result can be exported/re-crawled. */
export function hasExportableResultRun(target: ResultRunSlots, platform: Platform): boolean {
  return Boolean(String(target[platform] || "").trim());
}
