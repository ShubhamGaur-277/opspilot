import { describe, expect, it } from "vitest";
import { KnowledgeBase, tokenize } from "../src/kb/index.js";
import { KB_DIR } from "./helpers.js";

describe("KnowledgeBase", () => {
  it("loads the six policy articles with titles", async () => {
    const kb = await KnowledgeBase.fromDirectory(KB_DIR);
    expect(kb.articles).toHaveLength(6);
    expect(kb.articles.map((a) => a.title)).toContain("Refund policy");
  });

  it.each([
    ["duplicate charge refund", "refund-policy"],
    ["lost 2FA device", "account-security"],
    ["webhooks not firing", "api-troubleshooting"],
    ["GDPR data export deletion", "data-privacy"],
    ["download invoices", "billing-and-invoices"],
  ])("ranks the right article first for %s", async (query, id) => {
    const kb = await KnowledgeBase.fromDirectory(KB_DIR);
    expect(kb.search(query)[0]?.id).toBe(id);
  });

  it("returns an excerpt from the most relevant section", async () => {
    const kb = await KnowledgeBase.fromDirectory(KB_DIR);
    expect(kb.search("duplicate charge")[0]?.excerpt).toMatch(/^Duplicate or erroneous charges/);
  });

  it("returns nothing for stopword-only or unrelated queries", async () => {
    const kb = await KnowledgeBase.fromDirectory(KB_DIR);
    expect(kb.search("the and of")).toEqual([]);
    expect(kb.search("zebra xylophone")).toEqual([]);
  });

  it("stems simple plurals and past tenses", () => {
    expect(tokenize("Refunds refunded")).toEqual(["refund", "refund"]);
  });
});
