import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JsonFileStore } from "../src/store/json.js";
import type { Run } from "../src/domain/types.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "opspilot-store-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function run(id: string, status: Run["status"]): Run {
  return {
    id,
    ticketId: "T-1001",
    status,
    provider: "mock",
    model: "m",
    modelTurns: 1,
    usage: { inputTokens: 0, outputTokens: 0 },
    steps: [],
    messages: [],
    pending: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
}

describe("JsonFileStore", () => {
  it("seeds 12 tickets and 8 customers on first start and writes the file", async () => {
    const file = join(dir, "db.json");
    const store = new JsonFileStore(file);
    await store.init();
    expect(await store.listTickets()).toHaveLength(12);
    expect(await store.listCustomers()).toHaveLength(8);
    const saved = JSON.parse(await readFile(file, "utf8"));
    expect(saved.tickets).toHaveLength(12);
    // Atomic write: no temp file left behind.
    expect(await readdir(dir)).toEqual(["db.json"]);
  });

  it("persists changes across restarts", async () => {
    const file = join(dir, "db.json");
    const a = new JsonFileStore(file);
    await a.init();
    await a.updateTicket("T-1001", { priority: "high", tags: ["refund"] });
    await a.close();

    const b = new JsonFileStore(file);
    await b.init();
    expect(await b.getTicket("T-1001")).toMatchObject({ priority: "high", tags: ["refund"] });
  });

  it("filters tickets by status and priority", async () => {
    const store = new JsonFileStore();
    await store.init();
    const resolved = await store.listTickets({ status: "resolved" });
    expect(resolved.map((t) => t.id).sort()).toEqual(["T-1010", "T-1011"]);
    expect(await store.listTickets({ status: "resolved", priority: "low" })).toHaveLength(1);
  });

  it("returns copies, so callers can't mutate stored records", async () => {
    const store = new JsonFileStore();
    await store.init();
    const t = (await store.getTicket("T-1001"))!;
    t.tags.push("hacked");
    expect((await store.getTicket("T-1001"))!.tags).toEqual([]);
  });

  it("marks runs interrupted by a restart as failed", async () => {
    const file = join(dir, "db.json");
    const a = new JsonFileStore(file);
    await a.init();
    await a.saveRun(run("r1", "running"));
    await a.saveRun(run("r2", "awaiting_approval"));
    await a.close();

    const b = new JsonFileStore(file);
    await b.init();
    expect((await b.getRun("r1"))!.status).toBe("failed");
    expect((await b.getRun("r2"))!.status).toBe("awaiting_approval");
  });

  it("reset restores the seed data and drops runs", async () => {
    const store = new JsonFileStore();
    await store.init();
    await store.updateTicket("T-1002", { status: "triaged" });
    await store.saveRun(run("r1", "completed"));
    await store.reset();
    expect((await store.getTicket("T-1002"))!.status).toBe("new");
    expect(await store.listRuns("T-1001")).toEqual([]);
  });
});
