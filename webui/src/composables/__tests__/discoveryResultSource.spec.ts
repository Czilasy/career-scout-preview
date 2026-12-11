import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  annotateResultRunSource,
  emptyResultRunSlots,
  hasExportableResultRun,
  resetResultRunIds,
  setResultRunId,
} from "../discoveryResultSource";

describe("discoveryResultSource", () => {
  it("resets both slots", () => {
    const slots = { boss: "b1", zhilian: "z1" };
    resetResultRunIds(slots);
    expect(slots).toEqual(emptyResultRunSlots());
  });

  it("writes one platform and clears the sibling", () => {
    const slots = { boss: "b1", zhilian: "z1" };
    setResultRunId(slots, "boss", " b2 ", { clearOthers: true });
    expect(slots).toEqual({ boss: "b2", zhilian: "" });
    expect(hasExportableResultRun(slots, "boss")).toBe(true);
    expect(hasExportableResultRun(slots, "zhilian")).toBe(false);
  });

  it("annotates the owning result round on a job", () => {
    const job = { job_id: "j1" };
    annotateResultRunSource(job, "run-1");
    expect(job).toMatchObject({ _result_run_id: "run-1" });
  });
});

const ROOT = join(__dirname, "..", "..");

function productionSources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "tests") continue;
      out.push(...productionSources(full));
      continue;
    }
    if (!/\.(ts|vue)$/.test(name) || name.endsWith(".spec.ts")) continue;
    out.push(full);
  }
  return out;
}

describe("SC-001 structure: single implementation of result sources and result status", () => {
  it("resultRunIds is only rewritten through discoveryResultSource", () => {
    const offenders: string[] = [];
    for (const file of productionSources(ROOT)) {
      if (file.endsWith(join("composables", "discoveryResultSource.ts"))) continue;
      const text = readFileSync(file, "utf8");
      if (/resultRunIds\.value\s*=\s*\{/.test(text)) offenders.push(file.slice(ROOT.length + 1));
      if (/resultRunIds\.value\[[^\]]+\]\s*=/.test(text)) offenders.push(file.slice(ROOT.length + 1));
    }
    expect(offenders).toEqual([]);
  });

  it("job _result_run_id is only stamped by the projection helper", () => {
    const offenders: string[] = [];
    for (const file of productionSources(ROOT)) {
      if (file.endsWith(join("composables", "discoveryResultSource.ts"))) continue;
      const text = readFileSync(file, "utf8");
      if (/_result_run_id\s*=/.test(text)) offenders.push(file.slice(ROOT.length + 1));
    }
    expect(offenders).toEqual([]);
  });

  it("completion reads backend result_status, not track.status", () => {
    const results = readFileSync(join(ROOT, "composables", "useDiscoveryResults.ts"), "utf8");
    const tasks = readFileSync(join(ROOT, "composables", "useDiscoveryTasks.ts"), "utf8");
    expect(results).toMatch(/platformResultStatuses\[part\.platform\]\s*=\s*String\(part\.data\.result_status/);
    expect(tasks).toContain("platformResultStatuses");
    expect(tasks).not.toMatch(/platformStatuses\s*\?\?\s*\{\}/);
  });
});
