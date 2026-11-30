// The Docs tab of a project (v4 "App · 15 Project · Docs"): what the project has settled, written down. Each row
// has its title, a "thread moved on" badge when the Delta thread it came from kept going, the excerpt, who
// published it, when, and the thread (or "written in Trama"), its revision and reading time. The rail counts the
// docs and says how to publish one from Delta. `?doc=` opens one in the reader (App · 16 Project · Doc).
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import {
  LucideArrowUpRight,
  LucideDynamicIcon,
  LucideEllipsis,
  LucideFileText,
  LucideLink2,
  LucideMessagesSquare,
  LucidePencil,
  LucidePencilLine,
  LucidePlus,
  LucideRefreshCw,
  LucideTrash2,
} from '@lucide/angular';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import type { Project, ProjectDoc, ProjectDocSummary } from '../../../core/contracts/domain';
import { Clipboard } from '../../../core/notify/notifier';
import { TramaStore } from '../../../core/stores/trama.store';
import { UiStore } from '../../../core/stores/ui.store';
import { ActorAvatar } from '../../../shared/actor-avatar';
import { ProjectDocDialog } from './project-doc-dialog';
import { ProjectDocReader } from './project-doc-reader';
import {
  DOCS_FILTER_LABEL,
  DOCS_FILTERS,
  docCounts,
  docWhen,
  filterDocs,
  fromThread,
  newTurns,
  pushCommand,
  readMinutes,
  sourceName,
  type DocsFilter,
} from './project-docs-model';
import { ProjectDocsStore } from './project-docs.store';

@Component({
  selector: 'app-project-docs-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmButtonImports, HlmDropdownMenuImports, LucideDynamicIcon, ActorAvatar, ProjectDocDialog, ProjectDocReader],
  host: { class: 'flex min-w-0 flex-1 max-lg:flex-col' },
  template: `
    @let p = project();
    @if (docId(); as id) {
      <app-project-doc-reader class="min-w-0 flex-1" [project]="p" [docId]="id" [canEdit]="canEdit()" (back)="openDoc(null)" />
    } @else {
      <div class="flex min-w-0 flex-1 flex-col gap-[18px] px-4 py-[22px] sm:px-10">
        <section class="flex items-end gap-5 max-sm:flex-col max-sm:items-start" aria-label="Docs">
          <div class="flex min-w-0 flex-1 flex-col gap-1.5">
            <h2 class="font-title text-foreground m-0 text-[22px] leading-[normal] font-normal tracking-[-0.3px]">Docs</h2>
            <p class="text-muted-foreground m-0 max-w-[680px] text-[13px] leading-[18px]">
              What this project has settled, written down. Discuss it in a Delta thread; the agent publishes the result
              here and keeps the thread linked.
            </p>
          </div>
          @if (canEdit()) {
            <button hlmBtn class="shrink-0 gap-1.5" (click)="create()">
              <svg [lucideIcon]="plusIcon" [size]="14" aria-hidden="true"></svg>
              New doc
            </button>
          }
        </section>

        <div class="flex items-center gap-[18px] font-mono text-[10.5px] leading-[normal] uppercase" role="tablist" aria-label="Show">
          @for (f of filters; track f) {
            <button
              type="button"
              role="tab"
              class="outline-none hover:text-foreground focus-visible:underline"
              [class]="filter() === f ? 'text-foreground' : 'text-faint'"
              [attr.aria-selected]="filter() === f"
              (click)="filter.set(f)"
            >
              {{ filterLabel[f] }} <span class="ms-1 tabular-nums">{{ filterCount()[f] }}</span>
            </button>
          }
          <span class="min-w-0 flex-1"></span>
          <span class="text-faint normal-case max-sm:hidden">sorted by last update</span>
        </div>

        <div class="flex flex-col gap-3">
          @for (d of shown(); track d.id) {
            @let turns = moved(d);
            <article
              class="hover:bg-hover group flex cursor-pointer items-start gap-3.5 border px-3.5 py-3.5 transition-colors"
              [class]="turns ? 'border-primary/60 bg-primary/5' : 'border-border bg-card'"
              (click)="openDoc(d.id)"
            >
              <span class="border-border bg-background text-muted-foreground flex size-8 shrink-0 items-center justify-center border" aria-hidden="true">
                <svg [lucideIcon]="fileIcon" [size]="15"></svg>
              </span>
              <div class="flex min-w-0 flex-1 flex-col gap-1.5">
                <div class="flex min-w-0 flex-wrap items-center gap-2">
                  <a
                    class="text-foreground min-w-0 truncate text-[14.5px] leading-[20px] outline-none focus-visible:underline"
                    [attr.href]="'?tab=docs&doc=' + d.id"
                    (click)="$event.preventDefault(); $event.stopPropagation(); openDoc(d.id)"
                    >{{ d.title }}</a
                  >
                  @if (turns) {
                    <span class="border-primary/60 text-primary inline-flex items-center gap-1.5 border px-1.5 py-px font-mono text-[10.5px] leading-[14px]">
                      <svg [lucideIcon]="refreshIcon" [size]="11" aria-hidden="true"></svg>
                      thread moved on · {{ turns }} {{ turns === 1 ? 'turn' : 'turns' }}
                    </span>
                  }
                </div>
                @if (d.excerpt) {
                  <p class="text-muted-foreground m-0 line-clamp-2 text-[13px] leading-[18px] [overflow-wrap:anywhere]">{{ d.excerpt }}</p>
                }
                <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10.5px] leading-[16px]">
                  <app-actor-avatar [actor]="d.updatedBy" [size]="16" />
                  <span class="text-text-2 font-sans text-[12px]">{{ actorName(d) }}</span>
                  <span class="text-faint">·</span>
                  <span class="text-faint">{{ when(d) }}</span>
                  <span class="text-faint">·</span>
                  @if (d.sourceUrl) {
                    <a
                      class="text-primary inline-flex min-w-0 items-center gap-1.5 outline-none hover:underline focus-visible:underline"
                      [href]="d.sourceUrl"
                      target="_blank"
                      rel="noopener noreferrer"
                      [title]="d.sourceUrl"
                      (click)="$event.stopPropagation()"
                    >
                      <svg [lucideIcon]="threadIcon" [size]="12" class="shrink-0" aria-hidden="true"></svg>
                      <span class="truncate">{{ source(d) }}</span>
                      <svg [lucideIcon]="externalIcon" [size]="11" class="shrink-0" aria-hidden="true"></svg>
                    </a>
                  } @else {
                    <span class="text-faint inline-flex items-center gap-1.5">
                      <svg [lucideIcon]="writtenIcon" [size]="12" aria-hidden="true"></svg>
                      written in Trama
                    </span>
                  }
                </div>
              </div>
              <div class="flex shrink-0 items-start gap-3">
                <div class="flex flex-col items-end gap-1 font-mono text-[10.5px] leading-[14px]">
                  <span class="text-foreground">rev {{ d.revision }}</span>
                  <span class="text-faint whitespace-nowrap">{{ minutes(d) }} min read</span>
                </div>
                <button
                  type="button"
                  class="text-muted-foreground hover:text-foreground -mt-1 -mr-1 px-1 outline-none focus-visible:ring-2"
                  aria-label="Doc actions"
                  [hlmDropdownMenuTrigger]="menu"
                  (click)="$event.stopPropagation()"
                >
                  <svg [lucideIcon]="moreIcon" [size]="15" aria-hidden="true"></svg>
                </button>
                <ng-template #menu>
                  <hlm-dropdown-menu class="w-48">
                    <button hlmDropdownMenuItem (triggered)="openDoc(d.id)">
                      <svg [lucideIcon]="fileIcon" [size]="14"></svg> Open
                    </button>
                    <button hlmDropdownMenuItem (triggered)="copyLink(d)">
                      <svg [lucideIcon]="linkIcon" [size]="14"></svg> Copy link
                    </button>
                    @if (canEdit()) {
                      <button hlmDropdownMenuItem (triggered)="openDoc(d.id, true)">
                        <svg [lucideIcon]="editIcon" [size]="14"></svg> Edit as text
                      </button>
                      <button hlmDropdownMenuItem variant="destructive" (triggered)="remove(d)">
                        <svg [lucideIcon]="trashIcon" [size]="14"></svg> Delete
                      </button>
                    }
                  </hlm-dropdown-menu>
                </ng-template>
              </div>
            </article>
          } @empty {
            <div class="border-border flex flex-col gap-1.5 border border-dashed px-5 py-6">
              @if (store.failed()) {
                <p class="text-muted-foreground m-0 text-[13px]">The docs could not be loaded.</p>
              } @else if (store.loading() && !store.docs().length) {
                <p class="text-faint m-0 font-mono text-[11px]">Loading docs…</p>
              } @else if (store.docs().length) {
                <p class="text-muted-foreground m-0 text-[13px]">No doc here matches this filter.</p>
              } @else {
                <p class="text-foreground m-0 text-[13px]">No docs yet.</p>
                <p class="text-muted-foreground m-0 text-[13px] leading-[18px]">
                  Settle something in a Delta thread, then ask its agent to publish it with
                  <code class="font-mono text-[12px]">{{ command() }}</code>.
                </p>
              }
            </div>
          }
        </div>
      </div>

      <aside class="bg-card border-border flex shrink-0 flex-col max-lg:border-t lg:w-[300px] lg:border-l" aria-label="About the docs">
        <section class="border-border flex flex-col gap-2.5 border-b px-4 py-4">
          <span class="text-faint font-mono text-[10px] leading-[normal] uppercase">This project</span>
          <div class="flex items-center text-[13px] leading-[18px]">
            <span class="text-text-2 flex-1">Docs</span>
            <span class="text-foreground font-mono text-[11px] tabular-nums">{{ counts().all }}</span>
          </div>
          <div class="flex items-center text-[13px] leading-[18px]">
            <span class="text-text-2 flex-1">Published from Delta threads</span>
            <span class="text-foreground font-mono text-[11px] tabular-nums">{{ counts().threads }}</span>
          </div>
          <div class="flex items-center text-[13px] leading-[18px]">
            <span class="text-text-2 flex-1">Thread moved on</span>
            <span class="font-mono text-[11px] tabular-nums" [class]="counts().stale ? 'text-primary' : 'text-foreground'">{{ counts().stale }}</span>
          </div>
        </section>

        <section class="border-border flex flex-col gap-2.5 border-b px-4 py-4">
          <span class="text-faint font-mono text-[10px] leading-[normal] uppercase">Publish from Delta</span>
          <p class="text-text-2 m-0 text-[13px] leading-[18px]">
            In the thread where you worked it out, ask the agent to write it up. It publishes the settled version, not
            the conversation.
          </p>
          <button
            type="button"
            class="border-border bg-background text-foreground hover:border-primary/60 border px-2.5 py-2 text-start font-mono text-[11.5px] leading-[16px] [overflow-wrap:anywhere] outline-none focus-visible:ring-2"
            title="Copy the command"
            (click)="copyCommand()"
          >
            {{ command() }}
          </button>
          <p class="text-muted-foreground m-0 text-[12.5px] leading-[18px]">
            Run it again to publish a new revision. The thread link stays on the doc.
          </p>
        </section>

        <section class="flex flex-col gap-2.5 px-4 py-4">
          <span class="text-faint font-mono text-[10px] leading-[normal] uppercase">Who can edit</span>
          <p class="text-text-2 m-0 text-[13px] leading-[18px]">
            Admins, organizers and members edit. Guests of {{ p.name }} can read.
          </p>
        </section>
      </aside>
    }

    @if (canEdit()) {
      <app-project-doc-dialog [project]="p" [(open)]="dialogOpen" (saved)="opened($event)" />
    }
  `,
})
export class ProjectDocsTab {
  readonly project = input.required<Project>();
  /** `?doc=` (the doc open in the reader). */
  readonly docId = input<string | null | undefined>(null);

  protected readonly store = inject(ProjectDocsStore);
  private readonly trama = inject(TramaStore);
  private readonly ui = inject(UiStore);
  private readonly router = inject(Router);
  private readonly clipboard = inject(Clipboard);

  protected readonly plusIcon = LucidePlus;
  protected readonly fileIcon = LucideFileText;
  protected readonly refreshIcon = LucideRefreshCw;
  protected readonly threadIcon = LucideMessagesSquare;
  protected readonly externalIcon = LucideArrowUpRight;
  protected readonly writtenIcon = LucidePencilLine;
  protected readonly moreIcon = LucideEllipsis;
  protected readonly linkIcon = LucideLink2;
  protected readonly editIcon = LucidePencil;
  protected readonly trashIcon = LucideTrash2;
  protected readonly filters = DOCS_FILTERS;
  protected readonly filterLabel = DOCS_FILTER_LABEL;

  protected readonly filter = signal<DocsFilter>('all');
  protected readonly dialogOpen = signal(false);

  /** Writes need the `projects:update` permission: every member, not guests. */
  protected readonly canEdit = computed(() => this.trama.can('member') && !this.trama.isGuest());
  protected readonly counts = computed(() => docCounts(this.store.docs()));
  protected readonly filterCount = computed<Record<DocsFilter, number>>(() => {
    const c = this.counts();
    return { all: c.all, threads: c.threads, here: c.all - c.threads };
  });
  protected readonly shown = computed(() => filterDocs(this.store.docs(), this.filter()));
  /** The example in the rail: the doc whose thread moved on, else the latest, else a placeholder. */
  protected readonly command = computed(() => {
    const docs = this.store.docs();
    const doc = docs.find((d) => newTurns(d) > 0) ?? docs.find(fromThread) ?? docs[0];
    return pushCommand(this.project().key, doc?.title ?? 'Doc title');
  });

  constructor() {
    // The list loads with the tab (the project page loads it too, for the count).
    effect(() => {
      const id = this.project().id;
      untracked(() => void this.store.load(id));
    });
  }

  protected moved(d: ProjectDocSummary): number {
    return newTurns(d);
  }
  protected minutes(d: ProjectDocSummary): number {
    return readMinutes(d.words);
  }
  protected source(d: ProjectDocSummary): string {
    return sourceName(d);
  }
  protected when(d: ProjectDocSummary): string {
    return docWhen(d.updatedAt);
  }
  protected actorName(d: ProjectDocSummary): string {
    return this.trama.actorName(d.updatedBy);
  }

  protected openDoc(id: string | null, edit = false): void {
    this.store.editOnOpen.set(edit ? id : null);
    void this.router.navigate([], { queryParams: { doc: id }, queryParamsHandling: 'merge' });
  }

  protected create(): void {
    this.dialogOpen.set(true);
  }

  protected opened(doc: ProjectDoc): void {
    this.openDoc(doc.id);
  }

  protected copyLink(d: ProjectDocSummary): void {
    const url = new URL(location.href);
    url.search = '';
    url.searchParams.set('tab', 'docs');
    url.searchParams.set('doc', d.id);
    void this.clipboard.copy(url.toString(), 'Link copied');
  }

  protected copyCommand(): void {
    void this.clipboard.copy(this.command(), 'Command copied');
  }

  protected remove(d: ProjectDocSummary): void {
    const projectId = this.project().id;
    this.ui.setConfirmDelete({
      title: `Delete “${d.title}”?`,
      description: `The doc and its ${d.revision} ${d.revision === 1 ? 'revision' : 'revisions'} go for everyone. The thread it came from is not touched.`,
      onConfirm: async () => {
        await this.store.remove(projectId, d.id);
      },
    });
  }
}
