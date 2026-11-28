import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

export interface KbArticle {
  id: string;
  title: string;
  body: string;
}

export interface KbHit {
  id: string;
  title: string;
  /** The most relevant section of the article. */
  excerpt: string;
  score: number;
}

const STOPWORDS = new Set(
  "a an and are as at be by can do for from has have how i in is it its my of on or our that the this to was we what when where which who why will with you your".split(" "),
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem);
}

/** Tiny suffix stripper so "refunds"/"refunded" match "refund". Good enough for a keyword index. */
function stem(word: string): string {
  return word.replace(/(ing|ed|es|s)$/, "") || word;
}

/**
 * Small keyword-ranked knowledge base of markdown policy articles.
 * A production version would use embeddings (e.g. Titan V2 + pgvector, as in DocChat) or Bedrock Knowledge Bases.
 */
export class KnowledgeBase {
  constructor(readonly articles: KbArticle[]) {}

  static async fromDirectory(dir: string): Promise<KnowledgeBase> {
    const files = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort();
    const articles = await Promise.all(
      files.map(async (f) => {
        const raw = await readFile(join(dir, f), "utf8");
        const title = /^#\s+(.+)$/m.exec(raw)?.[1]?.trim() ?? basename(f, ".md");
        return { id: basename(f, ".md"), title, body: raw.replace(/^#\s+.+$/m, "").trim() };
      }),
    );
    return new KnowledgeBase(articles);
  }

  search(query: string, limit = 3): KbHit[] {
    const terms = new Set(tokenize(query));
    if (terms.size === 0) return [];
    return this.articles
      .map((a) => {
        const sections = a.body.split(/\n(?=## )/);
        let best = { text: sections[0] ?? "", score: -1 };
        for (const s of sections) {
          const score = countMatches(s, terms);
          if (score > best.score) best = { text: s, score };
        }
        const score = countMatches(a.title, terms) * 3 + countMatches(a.body, terms);
        return { id: a.id, title: a.title, excerpt: tidy(best.text), score };
      })
      .filter((h) => h.score > 0)
      .sort((x, y) => y.score - x.score)
      .slice(0, limit);
  }
}

function countMatches(text: string, terms: Set<string>): number {
  return tokenize(text).filter((t) => terms.has(t)).length;
}

function tidy(section: string): string {
  // "## Heading\nBody" -> "Heading: Body"
  const text = section.replace(/^##\s+(.+)\n/, "$1: ").replace(/\s+/g, " ").trim();
  return text.length > 600 ? `${text.slice(0, 597)}...` : text;
}
