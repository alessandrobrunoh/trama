import { TestBed } from '@angular/core/testing';
import { ApiClient } from '../../core/api/api-client';
import type { Issue, Workspace } from '../../core/contracts/domain';
import { SessionStore } from '../../core/session/session.store';
import { AllWorkspacesPage } from './all-workspaces-page';

describe('AllWorkspacesPage', () => {
  const workspace = (id: string) => ({
    id, slug: id, name: id,
    settings: { statuses: { issue: [{ id: 'custom', type: 'done', name: 'Done', color: '#000000' }] } },
  }) as Workspace;
  const issue = (id: string, workspaceId: string, assigneeId: string, status = 'in_progress') => ({
    id, workspaceId, assigneeId, status, title: id, key: id, updatedAt: '2026-01-01',
  }) as Issue;

  it('loads each workspace explicitly, filters the scope and reports failures', async () => {
    const list = vi.fn(async (slug: string) => {
      if (slug === 'failed') throw new Error('Forbidden');
      return [
        issue('mine', slug, 'me'),
        issue('theirs', slug, 'other'),
        issue('done', slug, 'me', 'custom'),
        issue('wrong workspace', 'elsewhere', 'me'),
      ];
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiClient, useValue: { issues: { list } } },
        { provide: SessionStore, useValue: {
          workspace: () => workspace('one'),
          workspaces: () => [workspace('one'), workspace('failed')],
          user: () => ({ id: 'me' }),
        } },
      ],
    });
    TestBed.overrideComponent(AllWorkspacesPage, {
      set: {
        imports: [],
        template: `
          <button (click)="scope.set('everyone')">Everyone</button>
          <span>{{ total() }}</span>
          @for (group of groups(); track group.workspace.id) {
            <p>{{ group.workspace.slug }}:{{ group.failed }}:{{ group.issues.length }}</p>
            @for (issue of group.issues; track issue.id) { <div>{{ issue.title }}</div> }
          }
        `,
      },
    });
    const fixture = TestBed.createComponent(AllWorkspacesPage);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(list.mock.calls.map(([slug]) => slug)).toEqual(['one', 'failed']);
    expect(fixture.nativeElement.textContent).toContain('one:false:1');
    expect(fixture.nativeElement.textContent).toContain('failed:true:0');
    expect(fixture.nativeElement.textContent).not.toContain('wrong workspace');
    fixture.nativeElement.querySelector('button').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('one:false:2');
    expect(fixture.nativeElement.textContent).not.toContain('done');
  });
});
