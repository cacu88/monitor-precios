/** Minimal robots.txt (RFC 9309) evaluator: groups by user-agent, Allow/Disallow with * and $, Crawl-delay. */
export type Robots = { isAllowed(pathWithQuery: string): boolean; crawlDelaySec: number | null };

type Rule = { allow: boolean; pattern: string };
type Group = { agents: string[]; rules: Rule[]; crawlDelay: number | null };

export const ALLOW_ALL: Robots = { isAllowed: () => true, crawlDelaySec: null };
export const DISALLOW_ALL: Robots = { isAllowed: () => false, crawlDelaySec: null };

function parseGroups(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === 'allow' || key === 'disallow') {
      if (value) current.rules.push({ allow: key === 'allow', pattern: value });
    } else if (key === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }
  return groups;
}

const MAX_PATTERN_LENGTH = 512;

/**
 * robots.txt glob match without regex (a hostile robots.txt can't trigger catastrophic
 * backtracking): '*' = any sequence, trailing '$' = end of path, otherwise prefix match.
 * Classic two-pointer wildcard matching, O(pattern × path) worst case.
 */
export function robotsMatch(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  let p = (anchored ? pattern.slice(0, -1) : pattern).replace(/\*+/g, '*');
  if (!anchored) p += '*';
  let i = 0;
  let j = 0;
  let star = -1;
  let mark = 0;
  while (i < path.length) {
    if (j < p.length && p[j] !== '*' && p[j] === path[i]) {
      i++;
      j++;
    } else if (j < p.length && p[j] === '*') {
      star = j++;
      mark = i;
    } else if (star !== -1) {
      j = star + 1;
      i = ++mark;
    } else return false;
  }
  while (j < p.length && p[j] === '*') j++;
  return j === p.length;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** productToken: our UA's product name, lowercase (e.g. "monitor-precios-demo"). */
export function parseRobots(text: string, productToken: string): Robots {
  const groups = parseGroups(text);
  const token = productToken.toLowerCase();
  const own = groups.filter((g) => g.agents.some((a) => a !== '*' && token.startsWith(a)));
  const chosen = own.length ? own : groups.filter((g) => g.agents.includes('*'));
  if (!chosen.length) return ALLOW_ALL;
  const rules = chosen.flatMap((g) => g.rules).filter((r) => r.pattern.length <= MAX_PATTERN_LENGTH);
  const delays = chosen.map((g) => g.crawlDelay).filter((d): d is number => d != null);
  return {
    crawlDelaySec: delays.length ? Math.max(...delays) : null,
    isAllowed(pathWithQuery: string) {
      const path = safeDecode(pathWithQuery);
      let best: { allow: boolean; len: number } | null = null;
      for (const r of rules) {
        if (!robotsMatch(r.pattern, path) && !robotsMatch(r.pattern, pathWithQuery)) continue;
        const len = r.pattern.length;
        // Longest match wins; on a tie Allow wins (RFC 9309).
        if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
      }
      return best ? best.allow : true;
    },
  };
}
