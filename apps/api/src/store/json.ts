import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Customer, FollowupTask, Refund, Run, Ticket } from "../domain/types.js";
import { seedCustomers, seedTickets } from "./seed.js";
import { NotFoundError, type SupportStore, type TicketFilter, type TicketPatch } from "./types.js";

interface Snapshot {
  version: 1;
  tickets: Ticket[];
  customers: Customer[];
  tasks: FollowupTask[];
  refunds: Refund[];
  runs: Run[];
}

const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3 } as const;

function seedSnapshot(now: Date): Snapshot {
  return { version: 1, tickets: seedTickets(now), customers: seedCustomers(), tasks: [], refunds: [], runs: [] };
}

/** Deep copy so callers can never mutate stored records by accident. */
const clone = <T>(value: T): T => structuredClone(value);

/**
 * In-process store persisted to a single JSON file with atomic writes (temp file + rename).
 * Without a file path it is purely in memory, which is what the tests use.
 */
export class JsonFileStore implements SupportStore {
  private data: Snapshot;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath?: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.data = seedSnapshot(this.now());
  }

  async init(): Promise<void> {
    if (this.filePath) {
      try {
        this.data = JSON.parse(await readFile(this.filePath, "utf8")) as Snapshot;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        await this.persist();
      }
    }
    // A run that was mid-flight when the process stopped can't be resumed safely: mark it failed.
    let changed = false;
    for (const run of this.data.runs) {
      if (run.status === "running") {
        run.status = "failed";
        run.finishedAt = this.now().toISOString();
        run.steps.push({ type: "error", message: "Server restarted while this run was in progress.", seq: run.steps.length, at: run.finishedAt });
        changed = true;
      }
    }
    if (changed) await this.persist();
  }

  async listTickets(filter: TicketFilter = {}): Promise<Ticket[]> {
    return clone(
      this.data.tickets
        .filter((t) => (!filter.status || t.status === filter.status) && (!filter.priority || t.priority === filter.priority))
        .sort((a, b) => {
          const pa = a.priority ? PRIORITY_RANK[a.priority] : 4;
          const pb = b.priority ? PRIORITY_RANK[b.priority] : 4;
          // Untriaged first, then by priority, then newest.
          const na = a.status === "new" ? 0 : 1;
          const nb = b.status === "new" ? 0 : 1;
          return na - nb || pa - pb || b.createdAt.localeCompare(a.createdAt);
        }),
    );
  }

  async getTicket(id: string): Promise<Ticket | null> {
    const t = this.data.tickets.find((x) => x.id === id);
    return t ? clone(t) : null;
  }

  async updateTicket(id: string, patch: TicketPatch): Promise<Ticket> {
    const t = this.data.tickets.find((x) => x.id === id);
    if (!t) throw new NotFoundError(`Ticket ${id} not found`);
    Object.assign(t, clone(patch), { updatedAt: this.now().toISOString() });
    await this.persist();
    return clone(t);
  }

  async getCustomerByEmail(email: string): Promise<Customer | null> {
    const c = this.data.customers.find((x) => x.email.toLowerCase() === email.trim().toLowerCase());
    return c ? clone(c) : null;
  }

  async listCustomers(): Promise<Customer[]> {
    return clone(this.data.customers);
  }

  async addTask(task: FollowupTask): Promise<void> {
    this.data.tasks.push(clone(task));
    await this.persist();
  }

  async listTasks(ticketId: string): Promise<FollowupTask[]> {
    return clone(this.data.tasks.filter((t) => t.ticketId === ticketId));
  }

  async addRefund(refund: Refund): Promise<void> {
    this.data.refunds.push(clone(refund));
    await this.persist();
  }

  async listRefunds(ticketId: string): Promise<Refund[]> {
    return clone(this.data.refunds.filter((r) => r.ticketId === ticketId));
  }

  async saveRun(run: Run): Promise<void> {
    const i = this.data.runs.findIndex((r) => r.id === run.id);
    if (i === -1) this.data.runs.push(clone(run));
    else this.data.runs[i] = clone(run);
    await this.persist();
  }

  async getRun(id: string): Promise<Run | null> {
    const r = this.data.runs.find((x) => x.id === id);
    return r ? clone(r) : null;
  }

  async listRuns(ticketId: string): Promise<Run[]> {
    return clone(this.data.runs.filter((r) => r.ticketId === ticketId).sort((a, b) => b.startedAt.localeCompare(a.startedAt)));
  }

  async reset(): Promise<void> {
    this.data = seedSnapshot(this.now());
    await this.persist();
  }

  async close(): Promise<void> {
    await this.writing;
  }

  /** Serialise writes and write atomically so a crash can't leave a half-written file. */
  private persist(): Promise<void> {
    const filePath = this.filePath;
    if (!filePath) return Promise.resolve();
    const json = JSON.stringify(this.data, null, 2);
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      await writeFile(tmp, json);
      await rename(tmp, filePath);
    });
    return this.writing;
  }
}
