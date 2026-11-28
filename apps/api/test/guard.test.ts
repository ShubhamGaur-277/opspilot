import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DailyLimitExceededError, estimateTokens, UsageGuard } from "../src/usage/guard.js";

describe("UsageGuard", () => {
  it("allows spending up to the limit and blocks beyond it", async () => {
    const g = new UsageGuard(100);
    g.assertCanSpend(100);
    await g.record(90);
    expect(() => g.assertCanSpend(10)).not.toThrow();
    expect(() => g.assertCanSpend(11)).toThrow(DailyLimitExceededError);
  });

  it("resets at the start of a new UTC day", async () => {
    let now = new Date("2026-11-28T23:59:00Z");
    const g = new UsageGuard(50, undefined, () => now);
    await g.record(50);
    expect(() => g.assertCanSpend(1)).toThrow();
    now = new Date("2026-11-29T00:00:01Z");
    expect(() => g.assertCanSpend(1)).not.toThrow();
    expect(g.snapshot()).toEqual({ day: "2026-11-29", tokens: 0, limit: 50 });
  });

  it("is disabled when the limit is 0", async () => {
    const g = new UsageGuard(0);
    await g.record(1_000_000);
    expect(() => g.assertCanSpend(1_000_000)).not.toThrow();
  });

  it("persists the counter across restarts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "opspilot-guard-"));
    try {
      const now = () => new Date("2026-11-28T10:00:00Z");
      const a = new UsageGuard(1000, join(dir, "usage.json"), now);
      await a.init();
      await a.record(400);
      const b = new UsageGuard(1000, join(dir, "usage.json"), now);
      await b.init();
      expect(b.snapshot().tokens).toBe(400);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("estimates about 4 characters per token", () => {
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });
});
