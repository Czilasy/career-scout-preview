import { describe, expect, it } from "vitest";
import { ref } from "vue";
import { useModeWarnings } from "../useModeWarnings";

const scope = (planned: number) => ({
  scope_digest: "sha256:x", planned_pages: planned,
}) as never;

describe("useModeWarnings 规模提示（SC-011）", () => {
  it("单平台只读当前草稿平台槽位", () => {
    const warnings = useModeWarnings(ref("custom"), ref(scope(20)));
    expect(warnings.value).not.toContain("任务规模过大可能封号");
    const large = useModeWarnings(ref("custom"), ref(scope(31)));
    expect(large.value).toContain("任务规模过大可能封号");
  });

  it("「全部」按两轨合计判规模，不只看当前平台", () => {
    // Each platform alone is under 30, the combined round is not.
    const combined = useModeWarnings(ref("custom"), ref(scope(20)), ref(35));
    expect(combined.value).toContain("任务规模过大可能封号");
    const small = useModeWarnings(ref("custom"), ref(scope(20)), ref(20));
    expect(small.value).not.toContain("任务规模过大可能封号");
  });

  it("极限档同时给出限流与规模两条提示", () => {
    const warnings = useModeWarnings(ref("extreme"), ref(scope(40)), ref(80));
    expect(warnings.value).toEqual(["有概率限流", "任务规模过大可能封号"]);
  });
});
