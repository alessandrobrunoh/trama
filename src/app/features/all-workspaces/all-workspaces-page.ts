import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiClient } from '../../core/api/api-client';
import type { Issue, Workspace } from '../../core/contracts/domain';
import { relativeTime } from '../../core/format';
import { SessionStore } from '../../core/session/session.store';
import { PageHeader } from '../../shared/page-header';

interface WorkspaceTasks {
  workspace: Workspace;
  issues: Issue[];
  failed: boolean;
}

@Component({
  selector: 'app-all-workspaces-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeader, RouterLink],
  template: `
    <app-page-header title="All workspaces" />
    <main class="mx-auto max-w-3xl px-[18px] pb-10 pt-5 sm:px-10">
      <header class="flex items-center gap-3 pb-3">
        <a class="text-muted-foreground flex size-10 items-center justify-center" [routerLink]="['/', slug(), 'overview']" aria-label="Back to Home">‹</a>
        <div>
          <p class="text-faint font-mono text-[10px] uppercase">{{ total() }} active · {{ groups().length }} workspaces{{ hasFailures() ? ' · incomplete' : '' }}</p>
          <h1 class="font-title text-foreground text-[26px]">All workspaces</h1>
        </div>
      </header>
      <div class="border-border flex flex-wrap items-center gap-2 border-b pb-3">
        <div class="border-border flex border" aria-label="Task scope">
          <button type="button" class="min-h-10 px-3 font-mono text-xs" [class.bg-secondary]="scope() === 'mine'" [attr.aria-pressed]="scope() === 'mine'" (click)="scope.set('mine')">Mine</button>
          <button type="button" class="min-h-10 px-3 font-mono text-xs" [class.bg-secondary]="scope() === 'everyone'" [attr.aria-pressed]="scope() === 'everyone'" (click)="scope.set('everyone')">Everyone</button>
        </div>
        @for (count of counts(); track count.type) {
          <span class="border-border text-muted-foreground flex items-center gap-1.5 border px-2 py-1 font-mono text-xs" [attr.aria-label]="count.label + ': ' + count.count">
            <span class="size-1.5 rounded-full" [style.background]="count.color" aria-hidden="true"></span>{{ count.count }}
          </span>
        }
      </div>
      @if (loading()) {
        <p class="text-muted-foreground py-6 text-sm" role="status">Loading tasks across workspaces…</p>
      } @else {
        @for (group of groups(); track group.workspace.id) {
          <section>
            <div class="border-border flex items-center gap-2 border-b py-2">
              <button type="button" class="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-left" [attr.aria-expanded]="!collapsed().has(group.workspace.id)" (click)="toggle(group.workspace.id)">
                <span class="text-faint" aria-hidden="true">{{ collapsed().has(group.workspace.id) ? '›' : '⌄' }}</span>
                <span class="bg-secondary flex size-5 shrink-0 items-center justify-center font-mono text-xs">{{ group.workspace.name.slice(0, 1) }}</span>
                <span class="text-foreground truncate text-sm">{{ group.workspace.name }}</span>
                @if (!group.failed) { <span class="text-faint font-mono text-xs">{{ group.issues.length }}</span> }
              </button>
              <a class="text-muted-foreground flex size-10 items-center justify-center" [routerLink]="['/', group.workspace.slug, 'tasks']" [attr.aria-label]="'Open ' + group.workspace.name + ' tasks'">↗</a>
            </div>
            @if (!collapsed().has(group.workspace.id)) {
              @if (group.failed) {
                <p class="text-muted-foreground py-3 text-sm">Could not load tasks for this workspace. <button class="underline" type="button" (click)="load()">Retry</button></p>
              } @else {
                <ul>
                  @for (issue of group.issues; track issue.id) {
                    <li>
                      <a class="border-border hover:bg-hover flex min-h-14 items-center gap-3 border-b py-2" [routerLink]="['/', group.workspace.slug, 'tasks', issue.key]">
                        <span class="size-2 shrink-0 rounded-full" [style.background]="status(group.workspace, issue).color" aria-hidden="true"></span>
                        <span class="flex min-w-0 flex-1 flex-col gap-1">
                          <span class="text-foreground text-sm">{{ issue.title }}</span>
                          <span class="text-faint font-mono text-[10px]">{{ issue.key }} · {{ status(group.workspace, issue).name }}</span>
                        </span>
                        <span class="text-faint shrink-0 font-mono text-[10px]">{{ ago(issue.updatedAt) }}</span>
                      </a>
                    </li>
                  } @empty {
                    <li class="text-muted-foreground py-3 text-sm">No active tasks in this scope.</li>
                  }
                </ul>
              }
            }
          </section>
        } @empty {
          <p class="text-muted-foreground py-6 text-sm">No workspaces available.</p>
        }
      }
    </main>
  `,
})
export class AllWorkspacesPage {
  private readonly api = inject(ApiClient);
  private readonly session = inject(SessionStore);
  protected readonly slug = computed(() => this.session.workspace()?.slug ?? '');
  protected readonly scope = signal<'mine' | 'everyone'>('mine');
  protected readonly loading = signal(true);
  protected readonly collapsed = signal<Set<string>>(new Set());
  private readonly results = signal<WorkspaceTasks[]>([]);
  private generation = 0;

  protected readonly groups = computed(() => this.results().map((group) => ({
    ...group,
    issues: group.issues
      .filter((issue) => {
        const type = this.status(group.workspace, issue).type;
        return !['draft', 'done', 'canceled'].includes(type) &&
          (this.scope() === 'everyone' || (!!this.session.user()?.id && issue.assigneeId === this.session.user()?.id));
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  })));
  protected readonly total = computed(() => this.groups().reduce((n, group) => n + group.issues.length, 0));
  protected readonly hasFailures = computed(() => this.groups().some((group) => group.failed));
  protected readonly counts = computed(() => [
    { type: 'in_progress', label: 'In progress', color: '#d9a441' },
    { type: 'in_review', label: 'In review', color: '#14918a' },
    { type: 'waiting_input', label: 'Waiting for input', color: '#d45b4b' },
  ].map((entry) => ({
    ...entry,
    count: this.groups().reduce((n, group) => n + group.issues.filter((issue) => this.status(group.workspace, issue).type === entry.type).length, 0),
  })));

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    const generation = ++this.generation;
    this.loading.set(true);
    const results = await Promise.all(this.session.workspaces().map(async (workspace) => {
      try {
        const issues = await this.api.issues.list(workspace.slug);
        return { workspace, issues: issues.filter((issue) => issue.workspaceId === workspace.id), failed: false };
      } catch {
        return { workspace, issues: [], failed: true };
      }
    }));
    if (generation === this.generation) {
      this.results.set(results);
      this.loading.set(false);
    }
  }

  protected toggle(id: string): void {
    this.collapsed.update((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  protected status(workspace: Workspace, issue: Issue): { type: string; name: string; color: string } {
    return workspace.settings.statuses.issue.find((entry) => entry.id === issue.status) ??
      { type: issue.status, name: issue.status.replaceAll('_', ' '), color: '#8c9096' };
  }

  protected ago(iso: string): string {
    return relativeTime(iso);
  }
}
