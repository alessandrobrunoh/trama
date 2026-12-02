import { defaultStatusCatalog, resolveStatusCatalog, type IssueStatus, type StatusEntry } from './domain';

describe('resolveStatusCatalog', () => {
  it('seeds Waiting Input between In Progress and In Review', () => {
    const issue = defaultStatusCatalog().issue.map((e) => [e.type, e.name]);
    expect(issue).toEqual([
      ['backlog', 'Backlog'],
      ['todo', 'Planning'],
      ['in_progress', 'In Progress'],
      ['waiting_input', 'Waiting Input'],
      ['in_review', 'In Review'],
      ['done', 'Merged'],
      ['canceled', 'Canceled'],
    ]);
  });

  it('restores a type missing from a stored catalog at its place in the workflow', () => {
    // A catalog saved before `waiting_input` existed, with a custom status after In Progress.
    const stored: StatusEntry<IssueStatus>[] = defaultStatusCatalog().issue.filter((e) => e.type !== 'waiting_input');
    stored.splice(3, 0, { id: 'st_qa', name: 'QA', icon: 'circle', color: '#5274e0', type: 'in_progress' });
    const ids = resolveStatusCatalog({ issue: stored }).issue.map((e) => e.id);
    expect(ids).toEqual(['backlog', 'todo', 'in_progress', 'st_qa', 'waiting_input', 'in_review', 'done', 'canceled']);
  });
});
