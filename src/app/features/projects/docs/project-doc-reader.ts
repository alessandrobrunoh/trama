// One doc of a project (v4 "App · 16 Project · Doc"): the crumb back to the list, the serif title with History and
// Edit as text, who published the revision and when, the thread it was discussed in, a banner when that thread
// moved on since, and the markdown. The rail has the outline, the source thread, the latest revisions and the
// tasks that link the doc. History shows an older revision in place of the current one.
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  LucideArrowLeft,
  LucideArrowUpRight,
  LucideDynamicIcon,
  LucideEllipsis,
  LucideHistory,
  LucideLink2,
  LucideMessagesSquare,
  LucidePencil,
  LucideRefreshCw,
  LucideTrash2,
} from '@lucide/angular';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import type { Issue, Project, ProjectDocRevision } from '../../../core/contracts/domain';
import { Clipboard } from '../../../core/notify/notifier';
import { TramaStore } from '../../../core/stores/trama.store';
import { UiStore } from '../../../core/stores/ui.store';
import { ActorAvatar } from '../../../shared/actor-avatar';
import { EntityRefs } from '../../../shared/entity-ref';
import { extractOutline, wordCount } from '../../../shared/heading-slug';
import { Markdown } from '../../../shared/markdown';
import { V3DialogHead } from '../../../shared/v3';
import { shortDate } from '../project-updates-model';
import { ProjectDocDialog } from './project-doc-dialog';
import { docWhen, newTurns, readMinutes, sourceName } from './project-docs-model';
import { ProjectDocsStore } from './project-docs.store';

const RAIL_REVISIONS = 3;
const MENTIONS_CAP = 5;

/** The markdown of a doc, in the reading type of the frame: serif headings, 14px prose, square code blocks. */
const ARTICLE =
  'block text-text-2 text-[14px] leading-[22px] ' +
  '[&_:is(h2,h3,h4)]:font-title [&_:is(h2,h3,h4)]:text-foreground [&_:is(h2,h3,h4)]:font-normal [&_:is(h2,h3,h4)]:tracking-[-0.2px] [&_:is(h2,h3,h4)]:scroll-mt-6 ' +
  '[&_h2]:mt-7 [&_h2]:text-[22px] [&_h3]:mt-6 [&_h3]:mb-2 [&_h3]:text-[20px] [&_h4]:mt-5 [&_h4]:text-[17px] ' +
  '[&_p]:my-2.5 [&_li]:my-2 [&_ul]:my-3 ' +
  '[&_pre]:bg-background [&_pre]:border-border [&_pre]:rounded-none [&_pre]:border [&_pre]:px-3.5 [&_pre]:py-3 [&_pre]:text-[12px] [&_pre]:leading-[21px] ' +
  '[&_blockquote]:border-primary/50';

@Component({
  selector: 'app-project-doc-reader',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    HlmButtonImports,
    HlmDialogImports,
    HlmDropdownMenuImports,
    LucideDynamicIcon,
    ActorAvatar,
    Markdown,
    V3DialogHead,
    ProjectDocDialog,
  ],
  host: { class: 'flex min-w-0 max-lg:flex-col' },
  template: `
    @let p = project();
    <div class="flex min-w-0 flex-1 flex-col gap-4 px-4 py-[22px] sm:px-10">
      <nav class="flex min-w-0 items-center gap-2 font-mono text-[10.5px] leading-[normal] uppercase" aria-label="Breadcrumb">
        <button
          type="button"
          class="text-faint hover:text-foreground inline-flex items-center gap-2 uppercase outline-none focus-visible:underline"
          (click)="back.emit()"
        >
          <svg [lucideIcon]="backIcon" [size]="12" aria-hidden="true"></svg>
          Docs
        </button>
        <span class="text-faint">/</span>
        <span class="text-text-2 min-w-0 truncate normal-case">{{ shownTitle() }}</span>
      </nav>

      @if (doc(); as d) {
        <header class="flex flex-col gap-3">
          <div class="flex items-start gap-3 max-sm:flex-col">
            <h1 class="font-title text-foreground m-0 min-w-0 flex-1 text-[30px] leading-[36px] font-normal tracking-[-0.4px] [overflow-wrap:anywhere]">
              {{ shownTitle() }}
            </h1>
            <div class="flex max-w-full flex-wrap items-center gap-2">
              <button hlmBtn variant="outline" size="sm" class="gap-1.5" (click)="historyOpen.set(true)">
                <svg [lucideIcon]="historyIcon" [size]="13" aria-hidden="true"></svg>
                History
              </button>
              @if (canEdit()) {
                <button hlmBtn variant="outline" size="sm" class="gap-1.5" (click)="edit()">
                  <svg [lucideIcon]="editIcon" [size]="13" aria-hidden="true"></svg>
                  Edit as text
                </button>
              }
              <button
                type="button"
                class="text-muted-foreground hover:text-foreground px-1 outline-none focus-visible:ring-2"
                aria-label="More doc actions"
                [hlmDropdownMenuTrigger]="menu"
              >
                <svg [lucideIcon]="moreIcon" [size]="15" aria-hidden="true"></svg>
              </button>
              <ng-template #menu>
                <hlm-dropdown-menu class="w-48">
                  <button hlmDropdownMenuItem (triggered)="copyLink()">
                    <svg [lucideIcon]="linkIcon" [size]="14"></svg> Copy link
                  </button>
                  <button hlmDropdownMenuItem (triggered)="copyMarkdown()">
                    <svg [lucideIcon]="editIcon" [size]="14"></svg> Copy markdown
                  </button>
                  @if (canEdit()) {
                    <button hlmDropdownMenuItem variant="destructive" (triggered)="remove()">
                      <svg [lucideIcon]="trashIcon" [size]="14"></svg> Delete doc
                    </button>
                  }
                </hlm-dropdown-menu>
              </ng-template>
            </div>
          </div>

          <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2 font-mono text-[10.5px] leading-[16px]">
            <app-actor-avatar [actor]="shownAuthor()" [size]="16" />
            <span class="text-text-2 font-sans text-[12px]">{{ authorName() }}</span>
            <span class="text-faint">{{ d.revision === 1 && !viewing() ? 'published' : 'edited' }} {{ shownWhen() }}</span>
            <span class="text-faint">·</span>
            <span class="text-faint">rev {{ shownRevision() }}</span>
            <span class="text-faint">·</span>
            <span class="text-faint">{{ minutes() }} min read</span>
            <span class="min-w-0 flex-1"></span>
            @if (d.sourceUrl) {
              <a
                class="border-border hover:border-primary/60 inline-flex min-w-0 items-center gap-1.5 border px-2 py-0.5 uppercase outline-none focus-visible:ring-2"
                [href]="d.sourceUrl"
                target="_blank"
                rel="noopener noreferrer"
                [title]="d.sourceUrl"
              >
                <svg [lucideIcon]="threadIcon" [size]="12" class="text-faint shrink-0" aria-hidden="true"></svg>
                <span class="text-faint">Discussed in</span>
                <span class="text-primary min-w-0 truncate normal-case">{{ source() }}</span>
                <svg [lucideIcon]="externalIcon" [size]="11" class="text-primary shrink-0" aria-hidden="true"></svg>
              </a>
            }
          </div>
        </header>

        @if (viewing(); as r) {
          <div class="border-border bg-card flex flex-wrap items-center gap-3 border px-4 py-3" role="status">
            <svg [lucideIcon]="historyIcon" [size]="15" class="text-muted-foreground shrink-0" aria-hidden="true"></svg>
            <p class="text-text-2 m-0 min-w-0 flex-1 text-[13px] leading-[18px]">
              You are reading rev {{ r.revision }} of {{ d.revision }}{{ r.note ? ': ' + r.note : '' }}.
            </p>
            <button hlmBtn variant="outline" size="sm" (click)="viewing.set(null)">Back to rev {{ d.revision }}</button>
          </div>
        } @else if (turns()) {
          <div class="border-primary/60 bg-primary/10 flex flex-wrap items-center gap-3 border px-4 py-3" role="status">
            <svg [lucideIcon]="refreshIcon" [size]="15" class="text-primary shrink-0" aria-hidden="true"></svg>
            <p class="text-foreground m-0 min-w-0 flex-1 text-[13px] leading-[18px]">
              The thread has {{ turns() }} new {{ turns() === 1 ? 'turn' : 'turns' }} since this revision. Ask the agent
              there to publish again, or keep this version.
            </p>
            <a hlmBtn variant="outline" size="sm" class="gap-1.5" [href]="d.sourceUrl" target="_blank" rel="noopener noreferrer">
              <svg [lucideIcon]="externalIcon" [size]="13" aria-hidden="true"></svg>
              Open thread
            </a>
          </div>
        }

        <app-markdown [class]="articleClass" class="w-full max-w-[720px] min-w-0" [source]="shownBody()" [link]="refs.linker()" [headingIds]="true" />
      } @else if (store.missing()) {
        <div class="border-border flex flex-col gap-2 border border-dashed px-5 py-6">
          <p class="text-foreground m-0 text-[14px]">This doc is not here any more.</p>
          <p class="text-muted-foreground m-0 text-[13px]">It may have been deleted, or the link is wrong.</p>
          <button hlmBtn variant="outline" size="sm" class="self-start" (click)="back.emit()">Back to docs</button>
        </div>
      } @else {
        <p class="text-faint m-0 font-mono text-[11px]">Loading the doc…</p>
      }
    </div>

    @if (doc(); as d) {
      <aside class="bg-card border-border flex shrink-0 flex-col max-lg:border-t lg:w-[300px] lg:border-l" aria-label="About this doc">
        @if (outline().length) {
          <section class="border-border flex flex-col gap-2.5 border-b px-4 py-4">
            <span class="text-faint font-mono text-[10px] leading-[normal] uppercase">On this page</span>
            <nav class="flex flex-col gap-1" aria-label="On this page">
              @for (h of outline(); track h.slug) {
                <a
                  class="border-l-2 py-0.5 text-[13px] leading-[18px] outline-none hover:text-foreground focus-visible:underline"
                  [class]="active() === h.slug ? 'border-red text-foreground' : 'text-muted-foreground border-transparent'"
                  [style.padding-left.px]="8 + (h.level - topLevel()) * 12"
                  [attr.href]="'#' + h.slug"
                  (click)="jump($event, h.slug)"
                  >{{ h.text }}</a
                >
              }
            </nav>
          </section>
        }

        @if (d.sourceUrl) {
          <section class="border-border flex flex-col gap-2.5 border-b px-4 py-4">
            <span class="text-faint font-mono text-[10px] leading-[normal] uppercase">Source thread</span>
            <a
              class="text-foreground hover:text-primary flex min-w-0 items-center gap-2 text-[13px] leading-[18px] outline-none focus-visible:underline"
              [href]="d.sourceUrl"
              target="_blank"
              rel="noopener noreferrer"
              [title]="d.sourceUrl"
            >
              <svg [lucideIcon]="threadIcon" [size]="14" class="shrink-0" aria-hidden="true"></svg>
              <span class="min-w-0 flex-1 truncate">{{ source() }}</span>
              <svg [lucideIcon]="externalIcon" [size]="12" class="text-primary shrink-0" aria-hidden="true"></svg>
            </a>
            @if (d.sourceTurns != null) {
              <div class="flex items-center text-[12.5px] leading-[18px]">
                <span class="text-muted-foreground flex-1">Turns when rev {{ d.revision }} was published</span>
                <span class="text-foreground font-mono text-[11px] tabular-nums">{{ d.sourceTurns }}</span>
              </div>
            }
            @if (d.sourceThread; as t) {
              @if (t.turns != null && d.sourceTurns != null) {
                <div class="flex items-center text-[12.5px] leading-[18px]">
                  <span class="text-muted-foreground flex-1">New turns since</span>
                  <span class="font-mono text-[11px] tabular-nums" [class]="turns() ? 'text-primary' : 'text-foreground'">{{ turns() }}</span>
                </div>
              }
              <div class="flex items-center text-[12.5px] leading-[18px]">
                <span class="text-muted-foreground flex-1">Last agent sync</span>
                <span class="text-foreground font-mono text-[11px]">{{ day(t.lastSyncAt) }}</span>
              </div>
            } @else {
              <p class="text-faint m-0 text-[12px] leading-[17px]">
                Link a task to this thread and sync it to see when the discussion moves on.
              </p>
            }
          </section>
        }

        <section class="border-border flex flex-col gap-2.5 border-b px-4 py-4">
          <span class="text-faint font-mono text-[10px] leading-[normal] uppercase">Revisions</span>
          @for (r of railRevisions(); track r.id) {
            <button
              type="button"
              class="flex min-w-0 items-center gap-2.5 text-start text-[12.5px] leading-[18px] outline-none hover:text-foreground focus-visible:underline"
              [class]="isShown(r) ? 'text-foreground' : 'text-text-2'"
              (click)="show(r)"
            >
              <span class="text-faint w-6 shrink-0 font-mono text-[10.5px]">r{{ r.revision }}</span>
              <span class="min-w-0 flex-1 truncate">{{ revisionLabel(r) }}</span>
              <span class="text-faint shrink-0 font-mono text-[10.5px]">{{ day(r.createdAt) }}</span>
            </button>
          }
          @if (store.revisions().length > railCap) {
            <button
              type="button"
              class="text-primary self-start font-mono text-[10.5px] leading-[normal] outline-none hover:underline focus-visible:underline"
              (click)="historyOpen.set(true)"
            >
              All {{ store.revisions().length }} revisions →
            </button>
          }
        </section>

        @if (mentions().length) {
          <section class="flex flex-col gap-2.5 px-4 py-4">
            <span class="text-faint font-mono text-[10px] leading-[normal] uppercase">Mentioned in</span>
            @for (i of mentions(); track i.id) {
              <a
                class="flex min-w-0 items-center gap-2.5 text-[12.5px] leading-[18px] outline-none hover:text-foreground focus-visible:underline"
                [routerLink]="['/', slug(), 'tasks', i.key]"
              >
                <span class="text-faint shrink-0 font-mono text-[10.5px]">{{ i.key }}</span>
                <span class="text-text-2 min-w-0 truncate">{{ i.title }}</span>
              </a>
            }
          </section>
        }
      </aside>

      <hlm-dialog [state]="historyOpen() ? 'open' : 'closed'" (closed)="historyOpen.set(false)">
        <hlm-dialog-content
          *hlmDialogPortal="let ctx"
          class="max-h-[80svh] gap-0 overflow-y-auto p-0 sm:w-[520px] sm:max-w-[520px]"
          [showCloseButton]="false"
        >
          <v3-dialog-head kicker="HISTORY" (dismiss)="historyOpen.set(false)">
            <h2 hlmDialogTitle>{{ d.title }}</h2>
          </v3-dialog-head>
          <p hlmDialogDescription class="sr-only">Every published revision of the doc, newest first. Pick one to read it.</p>
          <div class="flex flex-col py-1.5">
            @for (r of store.revisions(); track r.id) {
              <button
                type="button"
                class="hover:bg-hover flex min-w-0 items-start gap-3 px-[18px] py-2.5 text-start outline-none focus-visible:bg-hover"
                (click)="show(r); historyOpen.set(false)"
              >
                <span class="text-faint w-7 shrink-0 font-mono text-[11px] leading-[18px]">r{{ r.revision }}</span>
                <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span class="text-foreground truncate text-[13px] leading-[18px]">{{ revisionLabel(r) }}</span>
                  <span class="text-faint flex items-center gap-1.5 font-mono text-[10.5px] leading-[14px]">
                    <app-actor-avatar [actor]="r.author" [size]="14" />
                    {{ name(r) }} · {{ when(r.createdAt) }}
                    @if (r.sourceTurns != null) {
                      · {{ r.sourceTurns }} turns
                    }
                  </span>
                </span>
                @if (isShown(r)) {
                  <span class="text-primary shrink-0 font-mono text-[10.5px] leading-[18px]">reading</span>
                }
              </button>
            }
          </div>
        </hlm-dialog-content>
      </hlm-dialog>

      @if (canEdit()) {
        <app-project-doc-dialog [project]="p" [editing]="d" [(open)]="editOpen" />
      }
    }
  `,
})
export class ProjectDocReader {
  readonly project = input.required<Project>();
  readonly docId = input.required<string>();
  readonly canEdit = input(false);
  readonly back = output<void>();

  protected readonly store = inject(ProjectDocsStore);
  protected readonly refs = inject(EntityRefs);
  private readonly trama = inject(TramaStore);
  private readonly ui = inject(UiStore);
  private readonly clipboard = inject(Clipboard);

  protected readonly backIcon = LucideArrowLeft;
  protected readonly historyIcon = LucideHistory;
  protected readonly editIcon = LucidePencil;
  protected readonly moreIcon = LucideEllipsis;
  protected readonly linkIcon = LucideLink2;
  protected readonly trashIcon = LucideTrash2;
  protected readonly threadIcon = LucideMessagesSquare;
  protected readonly externalIcon = LucideArrowUpRight;
  protected readonly refreshIcon = LucideRefreshCw;
  protected readonly articleClass = ARTICLE;
  protected readonly railCap = RAIL_REVISIONS;

  protected readonly historyOpen = signal(false);
  protected readonly editOpen = signal(false);
  /** An older revision shown in place of the current one. */
  protected readonly viewing = signal<ProjectDocRevision | null>(null);
  /** The outline entry last jumped to. */
  private readonly jumped = signal<string | null>(null);

  protected readonly slug = computed(() => this.trama.slug() ?? '');
  /** The doc, once the one asked for is loaded. */
  protected readonly doc = computed(() => {
    const d = this.store.doc();
    return d && d.id === this.docId() ? d : null;
  });

  /** Changes only when a new revision is published, not when the same one is read again. */
  private readonly revisionNow = computed(() => this.doc()?.revision);

  protected readonly shownTitle = computed(() => this.viewing()?.title ?? this.doc()?.title ?? '');
  protected readonly shownBody = computed(() => this.viewing()?.body ?? this.doc()?.body ?? '');
  protected readonly shownRevision = computed(() => this.viewing()?.revision ?? this.doc()?.revision ?? 1);
  protected readonly shownAuthor = computed(() => this.viewing()?.author ?? this.doc()?.updatedBy);
  protected readonly authorName = computed(() => {
    const a = this.shownAuthor();
    return a ? this.trama.actorName(a) : '';
  });
  protected readonly shownWhen = computed(() => {
    const at = this.viewing()?.createdAt ?? this.doc()?.updatedAt;
    return at ? docWhen(at) : '';
  });
  protected readonly minutes = computed(() => readMinutes(wordCount(this.shownBody())));
  protected readonly turns = computed(() => {
    const d = this.doc();
    return d ? newTurns(d) : 0;
  });
  protected readonly source = computed(() => {
    const d = this.doc();
    return d ? sourceName(d) : '';
  });

  protected readonly outline = computed(() => {
    const items = extractOutline(this.shownBody());
    if (!items.length) return items;
    const top = Math.min(...items.map((h) => h.level));
    return items.filter((h) => h.level <= top + 1);
  });
  protected readonly topLevel = computed(() => Math.min(...this.outline().map((h) => h.level)));
  protected readonly active = computed(() => this.jumped() ?? this.outline()[0]?.slug ?? null);

  protected readonly railRevisions = computed(() => this.store.revisions().slice(0, RAIL_REVISIONS));

  /** Tasks whose description links this doc. */
  protected readonly mentions = computed<Issue[]>(() => {
    const id = this.doc()?.id;
    if (!id) return [];
    return this.trama
      .issues()
      .filter((i) => i.body?.includes(id))
      .slice(0, MENTIONS_CAP);
  });

  constructor() {
    // Load the doc asked for; another doc starts on its current revision.
    effect(() => {
      const projectId = this.project().id;
      const docId = this.docId();
      untracked(() => {
        this.viewing.set(null);
        this.jumped.set(null);
        void this.store.open(projectId, docId);
      });
    });
    // "Edit as text" from the list opens the editor once the doc is here.
    effect(() => {
      const d = this.doc();
      if (!d || !this.canEdit() || untracked(() => this.store.editOnOpen()) !== d.id) return;
      untracked(() => {
        this.store.editOnOpen.set(null);
        this.editOpen.set(true);
      });
    });
    // A new revision arrived (saved here or pushed from the thread): show it.
    effect(() => {
      if (this.revisionNow() === undefined) return;
      untracked(() => this.viewing.set(null));
    });
  }

  protected revisionLabel(r: ProjectDocRevision): string {
    return r.note?.trim() || (r.revision === 1 ? 'First version' : r.title);
  }
  protected name(r: ProjectDocRevision): string {
    return this.trama.actorName(r.author);
  }
  protected day(iso: string): string {
    return shortDate(iso);
  }
  protected when(iso: string): string {
    return docWhen(iso);
  }
  protected isShown(r: ProjectDocRevision): boolean {
    const v = this.viewing();
    return v ? v.id === r.id : r.revision === this.doc()?.revision;
  }

  /** The current revision clears the older one on show. */
  protected show(r: ProjectDocRevision): void {
    this.viewing.set(r.revision === this.doc()?.revision ? null : r);
    this.jumped.set(null);
  }

  protected jump(event: Event, slug: string): void {
    event.preventDefault();
    this.jumped.set(slug);
    document.getElementById(slug)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  protected edit(): void {
    this.viewing.set(null);
    this.editOpen.set(true);
  }

  protected copyLink(): void {
    const url = new URL(location.href);
    url.search = '';
    url.searchParams.set('tab', 'docs');
    url.searchParams.set('doc', this.docId());
    void this.clipboard.copy(url.toString(), 'Link copied');
  }

  protected copyMarkdown(): void {
    void this.clipboard.copy(this.shownBody(), 'Markdown copied');
  }

  protected remove(): void {
    const d = this.doc();
    if (!d) return;
    const projectId = this.project().id;
    this.ui.setConfirmDelete({
      title: `Delete “${d.title}”?`,
      description: `The doc and its ${d.revision} ${d.revision === 1 ? 'revision' : 'revisions'} go for everyone. The thread it came from is not touched.`,
      onConfirm: async () => {
        if (await this.store.remove(projectId, d.id)) this.back.emit();
      },
    });
  }
}
