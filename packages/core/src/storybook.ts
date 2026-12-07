export interface StoryEntry {
  id: string;
  title: string;
  name?: string;
  type?: string;
  importPath?: string;
  componentPath?: string;
}
export interface StoryIndex {
  entries: StoryEntry[];
}

export type FetchLike = (url: string, init?: { signal?: AbortSignal; method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

/** Storybook 7+ `index.json` (`entries`) and 6.4 `stories.json` (`stories`). Returns undefined on any failure. */
export async function fetchStoryIndex(url: string, fetchImpl: FetchLike, timeoutMs = 10_000): Promise<StoryIndex | undefined> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: ctl.signal });
    if (!res.ok) return undefined;
    return parseStoryIndex(await res.json());
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export function parseStoryIndex(json: unknown): StoryIndex | undefined {
  const root = json as { entries?: Record<string, StoryEntry>; stories?: Record<string, StoryEntry> } | null;
  const map = root?.entries ?? root?.stories;
  if (!map || typeof map !== "object") return undefined;
  return { entries: Object.values(map).filter((e) => e && typeof e.id === "string" && typeof e.title === "string") };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const stem = (p?: string) => (p ? (p.split("/").pop() ?? "").replace(/\.(stories|story|mdx?)?\.?[cm]?[jt]sx?$|\.mdx?$/i, "") : "");

/**
 * Link(s) for a component symbol. Matching, in order: last segment of the story title ("Forms/Button" → Button),
 * then the stem of the story file (Button.stories.tsx), then componentPath. Docs entries are preferred over stories.
 * Without a match the index is not guessed at: the caller falls back to the Storybook root.
 */
export function storyLinks(index: StoryIndex | undefined, baseUrl: string, symbol: string): string[] {
  const base = baseUrl.replace(/\/+$/, "");
  if (!index || !symbol || symbol === "*" || symbol === "default") return [];
  const want = norm(symbol);
  const byTitle = index.entries.filter((e) => norm(e.title.split("/").pop() ?? "") === want);
  const hits = byTitle.length ? byTitle : index.entries.filter((e) => norm(stem(e.importPath)) === want || norm(stem(e.componentPath)) === want);
  const docs = hits.find((e) => e.type === "docs");
  const story = hits.find((e) => e.type !== "docs");
  const out: string[] = [];
  if (docs) out.push(`${base}/?path=/docs/${docs.id}`);
  if (story) out.push(`${base}/?path=/story/${story.id}`);
  return out;
}
