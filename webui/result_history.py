"""Result history service: metadata, detail and explicit user deletion."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

from webui.whitebox import WhiteboxService

def _integrity_for_run(store, run_id: str, scrape_task_id: str = "") -> dict:
    try:
        row = store.get_screening_run(run_id) if run_id else None
        if row is not None and row.get("record_kind") == "result_snapshot":
            return WhiteboxService(store).integrity_for_result(
                str(run_id), str(scrape_task_id or ""))
        owner = "scrape" if str(run_id) == str(scrape_task_id or "") or str((row or {}).get("current_stage") or "") == "scrape" else "screening"
        return WhiteboxService(store).report(owner, str(run_id or scrape_task_id))["integrity"]
    except Exception:
        return {"conclusion": "unverifiable", "label": "无法确认", "evidence_complete": False,
                "primary_code": "legacy_evidence_missing", "primary_reason": "历史证据不足，无法确认",
                "recommendation": "建议重新执行", "revision": 0}

_CST = timezone(timedelta(hours=8))
_PREVIEW_LENGTH = 120


def _decode_json(value: Any, fallback: Any) -> Any:
    try:
        parsed = json.loads(value or "")
    except (TypeError, ValueError, json.JSONDecodeError):
        return fallback
    return parsed if isinstance(parsed, dict) else fallback


def _iso_epoch_ms(value: Any) -> int | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return int(value)
    try:
        parsed = datetime.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=_CST)
    return int(parsed.timestamp() * 1000)


def _keyword_summary(row: dict[str, Any]) -> str:
    search = _decode_json(row.get("search_params_json"), {})
    screening = search.get("screening") if isinstance(search.get("screening"), dict) else {}
    raw_keyword = (
        search.get("keyword") or search.get("keywords")
        or screening.get("keyword") or screening.get("keywords") or ""
    )
    if isinstance(raw_keyword, list):
        keyword = ", ".join(str(item) for item in raw_keyword if item)
    else:
        keyword = str(raw_keyword or "").strip()
    raw_city = (
        search.get("city") or search.get("cities")
        or screening.get("city") or screening.get("cities") or []
    )
    if isinstance(raw_city, str):
        cities = [raw_city]
    elif isinstance(raw_city, list):
        cities = [str(item) for item in raw_city if item]
    else:
        cities = []
    summary = keyword or "未记录关键词"
    if cities:
        summary += " / " + " ".join(cities)
    return summary


def _preview(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    if len(text) <= _PREVIEW_LENGTH:
        return text
    return text[:_PREVIEW_LENGTH] + "…"

def _build_source_summary_and_outcomes(store, run: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """从结果轮回查父抓取 run 的 source attempts，返回汇总与明细。"""
    params = run.get("execution_params") or {}
    parent_id = str(
        params.get("scrape_task_id") or params.get("source_run_id") or run.get("id") or ""
    )
    try:
        attempts = store.list_latest_source_attempts(parent_id)
    except Exception:
        attempts = []
    outcomes = []
    counts = {"non_empty": 0, "empty": 0, "failed": 0, "paused": 0}
    for attempt in attempts:
        outcomes.append({
            "combo_key": attempt["combo_key"],
            "attempt_no": attempt["attempt_no"],
            "outcome_kind": attempt["outcome_kind"],
            "job_count": attempt["job_count"],
            "input_hash": attempt["input_hash"],
            "error_code": attempt["error_code"],
        })
        if attempt["outcome_kind"] in counts:
            counts[attempt["outcome_kind"]] += 1
    return {"total_combos": len(outcomes), **counts}, outcomes


class ResultHistoryService:
    """Application-level history assembly and lifecycle operations."""

    def __init__(self, store):
        self.store = store

    def list_history(
        self, platform: str | None = None, profile_id: str | None = None,
    ) -> list[dict[str, Any]]:
        rows = self.store.list_history_rounds(platform, profile_id=profile_id)
        latest_ids: dict[str, str] = {}
        for row in rows:
            platform_key = str(row.get("platform") or "")
            if platform_key and row.get("archived_at") is None and platform_key not in latest_ids:
                latest_ids[platform_key] = str(row["id"])
        items = []
        for row in rows:
            platform_key = str(row.get("platform") or "")
            # 035：暴露该轮的抓取任务 id，供「查看该轮运行日志」按任务过滤。
            params = _decode_json(row.get("execution_params_json"), {})
            source_id = str(params.get("scrape_task_id") or row.get("id") or "")
            integrity = _integrity_for_run(self.store, str(row.get("id") or source_id), source_id)
            items.append({
                "run_id": str(row["id"]),
                "platform": row.get("platform"),
                "status": row.get("status"),
                "created_at": row.get("created_at"),
                "started_at": row.get("started_at"),
                "finished_at": row.get("finished_at"),
                "total_scraped": int(row.get("total_scraped") or 0),
                "total_kept": int(row.get("total_kept") or 0),
                "total_matched": int(row.get("match_count") or 0),
                "mismatch_count": int(row.get("mismatch_count") or 0),
                "total_dropped": int(row.get("total_dropped") or 0),
                "pending_count": int(row.get("pending_count") or 0),
                "keyword_summary": _keyword_summary(row),
                "profile_summary_preview": _preview(row.get("profile_summary")),
                "archived_at": row.get("archived_at"),
                "is_latest": bool(latest_ids.get(platform_key) == str(row["id"])),
                "scrape_task_id": str(params.get("scrape_task_id") or ""),
                "integrity": integrity,
            } | self._history_eligibility_fields(row))
        return items

    def _history_eligibility_fields(self, row: dict[str, Any]) -> dict[str, Any]:
        """047 US6：聚合轮次也用唯一资格 helper，旧响应保留兼容。

        缺 helper 或异常时退回「未给出资格」的兼容形状（不在此自算）。
        """
        analyze = getattr(self.store, "analyze_history_deletion", None)
        if not callable(analyze):
            return {}
        try:
            eligibility = analyze(
                str(row.get("id") or ""), profile_id=row.get("profile_id"),
            )
        except Exception:  # noqa: BLE001 - projection stays readable
            return {
                "can_delete": False,
                "delete_block_reason": "暂时无法确认删除资格",
            }
        return {
            "can_delete": bool(eligibility.get("can_delete")),
            "delete_block_reason": eligibility.get("delete_block_reason"),
        }

    def list_flow_history(self, profile_id: str) -> list[dict[str, Any]]:
        """Return one outer history item per Flow with platform inner tracks."""
        items = []
        flows = self.store.list_flows(profile_id, include_legacy=True)
        real_result_ids = {
            str(track.get("result_run_id"))
            for flow in flows if not flow.get("legacy")
            for track in flow.get("tracks", []) if track.get("result_run_id")
        }
        for flow in flows:
            if flow.get("legacy") and str(flow["id"]) in real_result_ids:
                continue
            results = self.store.get_flow_results(flow["id"], profile_id=profile_id)
            items.append({
                "flow_id": flow["id"],
                "profile_id": flow["profile_id"],
                "selection": flow["selection"],
                "status": flow["status"],
                "created_at": flow.get("created_at"),
                "updated_at": flow.get("updated_at"),
                "legacy": bool(flow.get("legacy")),
                "tracks": results["tracks"],
                "screened_count": results["screened_count"],
            })
        return items

    def get_round(self, run_id: str, profile_id: str | None = None) -> dict[str, Any] | None:
        run = self.store.get_screening_run(run_id)
        if run is None or run.get("record_kind") != "result_snapshot":
            return None
        owner = str(run.get("profile_id") or "")
        if profile_id and owner and owner != str(profile_id):
            # Spec041：不属于该画像的轮次按不存在处理，避免跨画像读详情；
            # 无归属（NULL/空）的老数据对所有画像可见（Spec041 收尾用户拍板：
            # 老数据要留在历史里能看见）。
            return None
        payload = self.store.load_latest_pipeline_result(run_id)
        if payload is None:
            return None
        result = payload.get("result") or {}
        if not (result.get("jobs") or result.get("dropped")):
            return None
        raw_status = str(run.get("status") or "done")
        source_summary, source_outcomes = _build_source_summary_and_outcomes(
            self.store, run)
        source_id = str(payload.get("scrape_task_id") or run_id)
        integrity = _integrity_for_run(self.store, str(run_id), source_id)
        return {
            "ok": True,
            "has_result": True,
            "source_run_id": str(run_id),
            "platform": run.get("platform"),
            "status": raw_status,
            "saved_at": payload.get("saved_at"),
            "started_at": _iso_epoch_ms(payload.get("started_at")),
            "finished_at": _iso_epoch_ms(payload.get("finished_at")),
            "script_params": payload.get("script_params") or {},
            "execution_config": payload.get("execution_config") or {},
            "scrape_task_id": str(payload.get("scrape_task_id") or ""),
            "source_summary": source_summary,
            "source_outcomes": source_outcomes,
            "integrity": integrity,
            "result": result,
        }

    def archive_all_current_results(self, profile_id: str | None = None) -> list[str]:
        """归档当前画像的当前结果（BOSS 与智联），保留为历史轮次。"""
        return self.store.archive_all_current_results(profile_id=profile_id)

    def archive_flow(self, flow_id: str, profile_id: str) -> list[str]:
        """Archive only result snapshots owned by the requested Flow."""
        return self.store.archive_flow_results(flow_id, profile_id)

    def delete_round(self, run_id: str, profile_id: str | None = None) -> bool:
        """手动整轮删除：关联轨道、任务、结果及日志一起清除，保留其他轨道。"""
        from webui import run_cleanup
        return run_cleanup.delete_run(self.store, run_id, profile_id=profile_id)

    def delete_flow(self, flow_id: str, profile_id: str | None = None) -> bool:
        """手动整流程删除：聚合流程内的全部平台轨道一次清除。"""
        return self.store.delete_flow_closure(str(flow_id), profile_id=profile_id)
