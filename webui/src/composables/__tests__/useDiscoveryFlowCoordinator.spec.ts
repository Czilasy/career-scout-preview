import { effectScope, ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDiscoveryState } from "../useDiscoveryState";
import { useDiscoveryParallelFlow } from "../useDiscoveryParallelFlow";
import { useDiscoverySceneState } from "../useDiscoverySceneState";
import { useDiscoverySearch } from "../useDiscoverySearch";
import { useDiscoveryFlowCoordinator } from "../useDiscoveryFlowCoordinator";

function unfinishedAllFlow() {
  return {
    id: "flow-guard",
    profile_id: "profile-guard",
    selection: "all" as const,
    status: "running",
    tracks: [
      { id: "b", flow_id: "flow-guard", platform: "boss" as const, status: "running" as const, stage: "scrape" as const },
      { id: "z", flow_id: "flow-guard", platform: "zhilian" as const, status: "queued" as const, stage: "scrape" as const },
    ],
  };
}

function build() {
  const state = useDiscoveryState({ profileId: "profile-guard" }, () => {});
  const flow = useDiscoveryParallelFlow({ profileId: "profile-guard" });
  flow.restore(unfinishedAllFlow());
  const parallelMode = ref(true);
  const notify = vi.fn();
  const sceneStore = useDiscoverySceneState();
  // Wire the real single-platform draft switch so the reset rules are the
  // production ones, not a test double.
  const search = useDiscoverySearch(state, {
    cancelActiveTasksForNewRound: vi.fn(async () => true),
    clearLatestResult: vi.fn(async () => true),
    enterSearchStep: vi.fn(),
    notify,
    openOneClickDialog: vi.fn(),
    props: { profileId: "profile-guard" },
    restoreRunningTask: vi.fn(async () => {}),
    startScrape: vi.fn(async () => {}),
  });
  const requestDraftPlatform = vi.fn((platform: "boss" | "zhilian") => search.requestDraftPlatform(platform));
  const scope = effectScope();
  const coordinator = scope.run(() => useDiscoveryFlowCoordinator({
    state,
    flow,
    parallelMode,
    results: { loadLatestResult: vi.fn(async () => {}) },
    sceneStore,
    profileId: () => "profile-guard",
    emitIslandNotice: vi.fn(),
    notify,
    requestDraftPlatform,
    openOneClick: vi.fn(),
    resetWorkflow: vi.fn(async () => true),
    abandonRound: vi.fn(async () => true),
    maybeAutoStartNewRound: vi.fn(async () => false),
    restoreWorkflowState: vi.fn(),
    restoreSaved02State: vi.fn(),
    loadAdvancedSettings: vi.fn(),
    loadFilterLabels: vi.fn(),
    loadCityCatalog: vi.fn(),
    restoreRunningTask: vi.fn(async () => {}),
  }))!;
  return { state, flow, parallelMode, requestDraftPlatform, notify, coordinator, scope };
}

describe("useDiscoveryFlowCoordinator 未结束切换守卫（SC-009）", () => {
  beforeEach(() => { sessionStorage.clear(); });

  it("拒绝切换时在 setDraftPlatform 之前返回，且五个现场字段未变", () => {
    const { state, flow, parallelMode, requestDraftPlatform, notify, coordinator, scope } = build();
    state.scrapeTaskId.value = "scrape-live";
    state.screenTaskId.value = "screen-live";
    state.scrapeSnapshot.value = { status: "running" };
    state.screenSnapshot.value = { status: "running" };
    state.setScopePreviewFor("boss", { scope_digest: "sha256:live" } as never);
    const before = {
      scrapeTaskId: state.scrapeTaskId.value,
      screenTaskId: state.screenTaskId.value,
      scrapeSnapshot: state.scrapeSnapshot.value,
      screenSnapshot: state.screenSnapshot.value,
      scopePreview: state.scopePreview.value,
    };

    coordinator.selectParallelMode("boss");

    expect(requestDraftPlatform).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("本轮仍在进行"), "warning");
    expect(parallelMode.value).toBe(true);
    expect(flow.flow.value?.id).toBe("flow-guard");
    expect({
      scrapeTaskId: state.scrapeTaskId.value,
      screenTaskId: state.screenTaskId.value,
      scrapeSnapshot: state.scrapeSnapshot.value,
      screenSnapshot: state.screenSnapshot.value,
      scopePreview: state.scopePreview.value,
    }).toEqual(before);
    scope.stop();
  });

  it("已收尾的失败轮允许切换，并按草稿规则重置", () => {
    const { state, flow, parallelMode, requestDraftPlatform, coordinator, scope } = build();
    flow.restore({
      id: "flow-failed-closed",
      profile_id: "profile-guard",
      selection: "all",
      status: "failed",
      tracks: [
        { id: "b", flow_id: "flow-failed-closed", platform: "boss", status: "failed", stage: "ai" },
        { id: "z", flow_id: "flow-failed-closed", platform: "zhilian", status: "done", stage: "complete" },
      ],
    });
    state.scrapeTaskId.value = "old-scrape";

    coordinator.selectParallelMode("zhilian");

    expect(requestDraftPlatform).toHaveBeenCalledWith("zhilian");
    expect(parallelMode.value).toBe(false);
    // Single-platform draft rule clears the previous scene.
    expect(state.scrapeTaskId.value).toBe("");
    expect(state.screenTaskId.value).toBe("");
    expect(state.scrapeSnapshot.value).toBeNull();
    expect(state.screenSnapshot.value).toBeNull();
    expect(state.scopePreview.value).toBeNull();
    scope.stop();
  });

  it("搜索上下文没有落地时拒绝提交，不会先建出空 Flow", async () => {
    const { flow, coordinator, scope } = build();
    // 没有走 prepareParallelDialog：现场是旧的已收尾轮，但对话框上下文为空。
    flow.restore(null);
    const startSpy = vi.spyOn(flow, "start");

    expect(flow.hasSearchContext.value).toBe(false);
    await coordinator.confirmParallelOneClick({ boss: {}, zhilian: {} });

    // start() 是唯一建 Flow 的入口：它没被调用就意味着没有空 Flow。
    expect(startSpy).not.toHaveBeenCalled();
    expect(coordinator.parallelMappingError.value).toContain("尚未就绪");
    scope.stop();
  });

  it("源码守卫在 requestDraftPlatform 之前返回（结构证据）", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const source = readFileSync(join(__dirname, "..", "useDiscoveryFlowCoordinator.ts"), "utf8");
    const guard = source.indexOf("本轮仍在进行，结束当前流程后才能切换平台");
    const request = source.indexOf("options.requestDraftPlatform(selection)");
    expect(guard).toBeGreaterThan(0);
    expect(request).toBeGreaterThan(guard);
    const guardBlock = source.slice(guard, request);
    expect(guardBlock).toContain("return;");
  });
});
