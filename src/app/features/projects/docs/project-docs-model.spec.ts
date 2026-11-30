import type { ProjectDocSummary } from '../../../core/contracts/domain';
import {
  docCounts,
  filterDocs,
  newTurns,
  pushCommand,
  readMinutes,
  sourceName,
} from './project-docs-model';

const doc = (over: Partial<ProjectDocSummary> = {}): ProjectDocSummary => ({
  id: 'pd_1',
  workspaceId: 'ws_1',
  projectId: 'p_1',
  title: 'Records model',
  excerpt: 'A record is frozen once its thread closes.',
  words: 400,
  revision: 1,
  createdBy: { type: 'user', id: 'u_1' },
  updatedBy: { type: 'user', id: 'u_1' },
  createdAt: '2026-11-20T10:00:00.000Z',
  updatedAt: '2026-11-24T10:00:00.000Z',
  ...over,
});

describe('project docs model', () => {
  it('counts the new turns only when both ends are known', () => {
    expect(newTurns(doc())).toBe(0);
    expect(newTurns(doc({ sourceTurns: 36 }))).toBe(0);
    expect(newTurns(doc({ sourceThread: { turns: 48, lastSyncAt: '2026-11-27T00:00:00Z' } }))).toBe(0);
    expect(
      newTurns(doc({ sourceTurns: 36, sourceThread: { turns: 48, lastSyncAt: '2026-11-27T00:00:00Z' } })),
    ).toBe(12);
    // a thread synced before the doc was published again never goes negative
    expect(
      newTurns(doc({ sourceTurns: 40, sourceThread: { turns: 36, lastSyncAt: '2026-11-27T00:00:00Z' } })),
    ).toBe(0);
  });

  it('splits docs from threads from those written here', () => {
    const docs = [doc({ id: 'a', sourceUrl: 'https://delta.app/t/1' }), doc({ id: 'b' })];
    expect(filterDocs(docs, 'all').map((d) => d.id)).toEqual(['a', 'b']);
    expect(filterDocs(docs, 'threads').map((d) => d.id)).toEqual(['a']);
    expect(filterDocs(docs, 'here').map((d) => d.id)).toEqual(['b']);
  });

  it('counts docs for the rail', () => {
    const docs = [
      doc({ sourceUrl: 'https://x', sourceTurns: 1, sourceThread: { turns: 3, lastSyncAt: '' } }),
      doc({ sourceUrl: 'https://y' }),
      doc(),
    ];
    expect(docCounts(docs)).toEqual({ all: 3, threads: 2, stale: 1 });
  });

  it('names the source by its label, else by its URL', () => {
    expect(sourceName({ sourceUrl: 'https://delta.app/t/1', sourceLabel: ' Immutable records ' })).toBe(
      'Immutable records',
    );
    expect(sourceName({ sourceUrl: 'https://delta.app/t/1/' })).toBe('delta.app/t/1');
  });

  it('reads in at least a minute', () => {
    expect(readMinutes(0)).toBe(1);
    expect(readMinutes(800)).toBe(4);
  });

  it('quotes the title in the push command', () => {
    expect(pushCommand('WEB', 'Records model')).toBe('trama docs push WEB --title "Records model"');
    expect(pushCommand('WEB', 'The "v2" plan')).toBe('trama docs push WEB --title "The \\"v2\\" plan"');
  });
});
