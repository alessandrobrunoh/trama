// Pure helpers of the Docs tab (no Angular here): which docs came from a thread, whether the thread moved on
// since the revision on show, reading time, and the source line of a doc.
import type { ProjectDocSummary } from '../../../core/contracts/domain';
import { ago } from '../../../shared/ago';
import { readingMinutes } from '../../../shared/heading-slug';
import { shortDate } from '../project-updates-model';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** "2h ago" within a week, else the day ("Nov 24"). */
export function docWhen(iso: string, now = Date.now()): string {
  if (now - Date.parse(iso) >= WEEK_MS) return shortDate(iso);
  const a = ago(iso, now);
  return a === 'now' ? 'just now' : `${a} ago`;
}

export type DocsFilter = 'all' | 'threads' | 'here';

export const DOCS_FILTERS: readonly DocsFilter[] = ['all', 'threads', 'here'];

export const DOCS_FILTER_LABEL: Record<DocsFilter, string> = {
  all: 'All',
  threads: 'From threads',
  here: 'Written here',
};

/** A doc that links where it was discussed (published from a Delta thread, or any link). */
export const fromThread = (doc: Pick<ProjectDocSummary, 'sourceUrl'>): boolean => !!doc.sourceUrl;

export function filterDocs<T extends ProjectDocSummary>(docs: readonly T[], filter: DocsFilter): T[] {
  if (filter === 'threads') return docs.filter(fromThread);
  if (filter === 'here') return docs.filter((d) => !fromThread(d));
  return [...docs];
}

/**
 * Turns the source thread gained since the revision on show: known when the agent reported the turns at
 * publish time and a task linking the same thread synced it since. 0 when it has not moved, or nobody knows.
 */
export function newTurns(doc: Pick<ProjectDocSummary, 'sourceTurns' | 'sourceThread'>): number {
  const now = doc.sourceThread?.turns;
  if (doc.sourceTurns == null || now == null) return 0;
  return Math.max(0, now - doc.sourceTurns);
}

/** Whole minutes at 200 words a minute, at least 1 for any text. */
export const readMinutes = (words: number): number => Math.max(1, readingMinutes(words));

/** What the source link shows: the label the agent gave, else the URL without its scheme. */
export function sourceName(doc: Pick<ProjectDocSummary, 'sourceUrl' | 'sourceLabel'>): string {
  if (doc.sourceLabel?.trim()) return doc.sourceLabel.trim();
  return (doc.sourceUrl ?? '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

/** The command an agent runs in the thread to publish (or revise) the doc with this title. */
export const pushCommand = (projectKey: string, title: string): string =>
  `trama docs push ${projectKey} --title "${title.replaceAll('"', '\\"')}"`;

/** Counts for the rail: all docs, those from threads, and those whose thread moved on. */
export function docCounts(docs: readonly ProjectDocSummary[]): {
  all: number;
  threads: number;
  stale: number;
} {
  return {
    all: docs.length,
    threads: docs.filter(fromThread).length,
    stale: docs.filter((d) => newTurns(d) > 0).length,
  };
}
