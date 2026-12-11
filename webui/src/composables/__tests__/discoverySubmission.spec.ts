import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  buildSearchSubmission,
  normalizeSubmissionPages,
  preflightSearchSubmission,
  previewSearchScope,
  submitSearch,
  type DiscoveryRequest,
} from "../discoverySubmission";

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

function countCallSites(needle: string): Array<{ file: string; count: number }> {
  const hits: Array<{ file: string; count: number }> = [];
  for (const file of productionSources(ROOT)) {
    const text = readFileSync(file, "utf8");
    const count = text.split(needle).length - 1;
    if (count) hits.push({ file: file.slice(ROOT.length + 1).split("\\").join("/"), count });
  }
  return hits;
}

const baseInput = {
  platform: "boss" as const,
  profileId: "profile-1",
  keywords: ["Python", "Go"],
  cities: ["上海"],
  locations: [],
  pages: 10,
  scopeDigest: "sha256:scope",
  profileSummary: "后端工程师",
  profileFacts: { years: 3 },
};

describe("discoverySubmission", () => {
  it("builds the single script_params shape with pages, digest and profile facts", () => {
    const body = buildSearchSubmission(baseInput) as Record<string, unknown>;
    expect(body.platform).toBe("boss");
    expect(body.profile_id).toBe("profile-1");
    expect(body.scope_digest).toBe("sha256:scope");
    expect(body.profile_summary).toBe("后端工程师");
    expect(body.profile_facts).toEqual({ years: 3 });
    const params = body.script_params as Record<string, unknown>;
    expect(params).toMatchObject({
      keyword: "Python,Go",
      city: ["上海"],
      pages: 10,
      filters: {},
    });
  });

  it("defaults pages to 3 and never to 1", () => {
    expect(normalizeSubmissionPages(undefined)).toBe(3);
    expect(normalizeSubmissionPages(0)).toBe(3);
    const body = buildSearchSubmission({ ...baseInput, pages: undefined });
    expect((body.script_params as Record<string, unknown>).pages).toBe(3);
  });

  it("builds identical requests for single-platform and Flow start", () => {
    const single = buildSearchSubmission({ ...baseInput, platform: "zhilian" });
    const flow = buildSearchSubmission({
      ...baseInput,
      platform: "zhilian",
      flowId: "flow-1",
      autoScreen: true,
      autoScreenFields: { salary: ["406"] },
      autoScreenProfile: "后端工程师",
      autoScreenFacts: { years: 3 },
      crossPlatformDedupe: true,
    });
    const strip = (body: Record<string, unknown>) => {
      const copy = { ...body };
      delete copy.flow_id;
      delete copy.auto_screen;
      delete copy.auto_screen_fields;
      delete copy.auto_screen_profile;
      delete copy.auto_screen_facts;
      delete copy.cross_platform_dedupe;
      return copy;
    };
    expect(strip(flow)).toEqual(single);
    expect(flow.auto_screen_fields).toEqual({ salary: ["406"] });
    expect(flow.auto_screen_profile).toBe("后端工程师");
    expect(flow.cross_platform_dedupe).toBe(true);
  });

  it("submits through the one execute-search call site", async () => {
    const request = vi.fn(async () => ({ task_id: "t1" })) as unknown as DiscoveryRequest & { mock: { calls: unknown[][] } };
    await submitSearch({ platform: "boss" }, request);
    expect(request).toHaveBeenCalledWith(
      "/api/execute-search", { method: "POST", json: { platform: "boss" } },
    );
    expect(countCallSites('"/api/execute-search"')).toEqual([
      { file: "composables/discoverySubmission.ts", count: 1 },
    ]);
  });

  it("previews through the one search-scope call site", async () => {
    const request = vi.fn(async () => ({
      ok: true,
      scope: { scope_digest: "sha256:x", pages_per_combination: 3, planned_pages: 3 },
    })) as unknown as DiscoveryRequest;
    const scope = await previewSearchScope({
      platform: "boss", keywords: ["Python"], cities: ["上海"], locations: [], pages: undefined,
    }, request);
    expect(scope.scope_digest).toBe("sha256:x");
    expect(request).toHaveBeenCalledWith(
      "/api/search-scope/preview",
      expect.objectContaining({ method: "POST" }),
    );
    expect(countCallSites('"/api/search-scope/preview"')).toEqual([
      { file: "composables/discoverySubmission.ts", count: 1 },
    ]);
  });

  it("reads the same cross-platform dedupe switch in both modes (SC-002)", () => {
    const root = join(__dirname, "..", "..");
    const single = readFileSync(join(root, "composables", "useDiscoveryExecution.ts"), "utf8");
    const parallel = readFileSync(join(root, "composables", "useDiscoveryParallelFlow.ts"), "utf8");
    // Both modes import the one switch function from the dialog module.
    for (const source of [single, parallel]) {
      expect(source).toMatch(/import \{[\s\S]*?crossPlatformDedupeEnabled[\s\S]*?\} from "\.\.\/components\/OneClickScreenDialog\.vue";/);
    }
    // No second implementation of the storage key lookup.
    const dialog = readFileSync(join(root, "components", "OneClickScreenDialog.vue"), "utf8");
    expect(dialog).toMatch(/export function crossPlatformDedupeEnabled/);
    for (const source of [single, parallel]) {
      expect(source).not.toMatch(/localStorage\.getItem\(DEDUPE_STORAGE_KEY\)/);
    }
    // Single-platform sends it to /api/ai-screen, dual to /api/execute-search,
    // both from the same function value.
    expect(single).toContain("cross_platform_dedupe: crossPlatformDedupeEnabled()");
    expect(parallel).toContain("const crossPlatformDedupe = crossPlatformDedupeEnabled();");
    expect(parallel).toContain("crossPlatformDedupe,");
  });

  it("blocks an empty account pool before any Flow is created", async () => {
    const requestMock = vi.fn(async () => ({ accounts: [{ pool: { selected: false } }] }));
    const request = requestMock as unknown as DiscoveryRequest;
    const result = await preflightSearchSubmission({
      platforms: ["boss", "zhilian"],
      keywords: ["Python"],
      cities: ["上海"],
    }, request);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("account_pool");
    expect(requestMock).toHaveBeenCalledTimes(1);
    const calls = requestMock.mock.calls as unknown as Array<[string, unknown?]>;
    expect(calls[0][0]).toBe("/api/browser-accounts");
    expect(calls.some(([url]) => String(url).includes("/api/flows"))).toBe(false);
  });

  it("blocks an unconfirmed profile and an unavailable platform on the same entry", async () => {
    const request = vi.fn(async () => ({ accounts: [{ pool: { selected: true } }] })) as unknown as DiscoveryRequest;
    const unconfirmed = await preflightSearchSubmission({
      platforms: ["boss"], keywords: ["Python"], cities: ["上海"], profileConfirmed: false,
    }, request);
    expect(unconfirmed.reason).toBe("profile_unconfirmed");
    const disabled = await preflightSearchSubmission({
      platforms: ["boss", "zhilian"], keywords: ["Python"], cities: ["上海"],
      platformEnabled: { zhilian: false },
    }, request);
    expect(disabled.reason).toBe("platform_unavailable");
  });
});
