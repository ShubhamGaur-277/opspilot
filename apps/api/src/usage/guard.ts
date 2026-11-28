import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * App-level spending guard: caps how many model tokens OpsPilot may use per UTC day.
 * AWS billing data can lag by hours, so this is the fastest line of defence against
 * a runaway loop or abuse. It complements (not replaces) AWS spend limits and budgets.
 */
export interface UsageSnapshot {
  day: string;
  tokens: number;
  limit: number;
}

export class DailyLimitExceededError extends Error {
  constructor(readonly snapshot: UsageSnapshot) {
    super(
      `Daily AI usage limit reached (${snapshot.tokens.toLocaleString()} of ${snapshot.limit.toLocaleString()} tokens). ` +
        "It resets at 00:00 UTC. Raise DAILY_TOKEN_LIMIT in .env if you need more.",
    );
  }
}

/** Rough token estimate for text we send to embedding models (≈4 characters per token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export class UsageGuard {
  private day = "";
  private tokens = 0;
  private writing: Promise<void> = Promise.resolve();

  /**
   * @param limit max tokens per UTC day; 0 disables the guard.
   * @param filePath where to persist the counter so restarts don't reset it; omit in tests.
   */
  constructor(
    readonly limit: number,
    private readonly filePath?: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async init(): Promise<void> {
    if (!this.filePath) return;
    try {
      const saved = JSON.parse(await readFile(this.filePath, "utf8")) as { day: string; tokens: number };
      this.day = saved.day;
      this.tokens = saved.tokens;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }

  snapshot(): UsageSnapshot {
    this.rollover();
    return { day: this.day, tokens: this.tokens, limit: this.limit };
  }

  /** Throws if spending `expected` more tokens today would exceed the limit. */
  assertCanSpend(expected = 0): void {
    if (this.limit <= 0) return;
    this.rollover();
    if (this.tokens + expected > this.limit) throw new DailyLimitExceededError(this.snapshot());
  }

  async record(tokens: number): Promise<void> {
    if (tokens <= 0) return;
    this.rollover();
    this.tokens += tokens;
    await this.persist();
  }

  private rollover(): void {
    const today = this.now().toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.tokens = 0;
    }
  }

  private persist(): Promise<void> {
    const filePath = this.filePath;
    if (!filePath) return Promise.resolve();
    const data = JSON.stringify({ day: this.day, tokens: this.tokens });
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(`${filePath}.tmp`, data);
      await rename(`${filePath}.tmp`, filePath);
    });
    return this.writing;
  }
}
