import type { SharedProject } from '../../core/contracts/domain';
import { matchSharedProjects } from './shared-project-hits';

function project(id: string, name: string, placement?: SharedProject['placement']): SharedProject {
  return {
    id,
    name,
    key: id.toUpperCase(),
    color: '#888888',
    workspace: { id: 'ws_acme', slug: 'acme', name: 'Acme Corp' },
    role: 'member',
    placement,
  };
}

describe('searching projects shared with me', () => {
  const unplaced = project('web', 'Website redesign');
  const placed = project('app', 'Mobile app', {
    projectId: 'app',
    workspaceId: 'ws_mine',
    position: 0,
  });
  const hidden = project('ops', 'Ops runbooks', {
    projectId: 'ops',
    workspaceId: null,
    position: 0,
  });
  const all = [unplaced, placed, hidden];

  it('finds hidden projects as well as shown ones', () => {
    expect(matchSharedProjects(all, 'runbooks')).toEqual([hidden]);
    expect(matchSharedProjects(all, 'mobile')).toEqual([placed]);
  });

  it('matches the owning workspace, ranked below a name match', () => {
    const named = project('acm', 'Acme portal');
    expect(matchSharedProjects([unplaced, named], 'acme').map((p) => p.id)).toEqual(['acm', 'web']);
  });

  it('returns nothing for an empty query and respects the limit', () => {
    expect(matchSharedProjects(all, '  ')).toEqual([]);
    expect(matchSharedProjects(all, 'acme', 2)).toHaveLength(2);
  });
});
