import type { SharedProject } from '../../core/contracts/domain';
import { sharedProjectsShown } from './project-model';

const shared = (
  id: string,
  owner: string,
  placement?: SharedProject['placement'],
): SharedProject => ({
  id,
  name: id,
  key: id.toUpperCase(),
  color: '#6b7280',
  workspace: { id: owner, slug: owner, name: owner },
  role: 'guest',
  placement,
});

describe('sharedProjectsShown', () => {
  const items = [
    shared('unplaced', 'ws_other'),
    shared('here', 'ws_other', { projectId: 'here', workspaceId: 'ws_me', position: 0 }),
    shared('elsewhere', 'ws_other', {
      projectId: 'elsewhere',
      workspaceId: 'ws_third',
      position: 0,
    }),
    shared('hidden', 'ws_other', { projectId: 'hidden', workspaceId: null, position: 0 }),
    shared('owned-here', 'ws_me'),
  ];

  it('shows the unplaced ones and the ones placed in this workspace', () => {
    expect(sharedProjectsShown(items, 'ws_me').map((p) => p.id)).toEqual(['unplaced', 'here']);
  });

  it('leaves out the ones the workspace owns, which it already lists as its own', () => {
    expect(sharedProjectsShown(items, 'ws_other').map((p) => p.id)).not.toContain('unplaced');
  });

  it('shows only the unplaced ones before the workspace is known', () => {
    expect(sharedProjectsShown(items, undefined).map((p) => p.id)).toEqual([
      'unplaced',
      'owned-here',
    ]);
  });
});
