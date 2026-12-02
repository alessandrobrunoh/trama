// The releases (milestones on the wire) of a project as v3 "08 · Project" draws them: the next one open as a
// card (progress bar by status, legend, its open tasks), the others as a line with a thin bar, shipped ones as a
// single line. The counts and "view all" open the Tasks tab filtered by the release.
// People who manage projects also get "Add release" in the header, the target date on the date text, and a "⋯"
// per release (rename and description in place, date presets, move up / down, delete with Undo).
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink, type Params } from '@angular/router';
import { format } from 'date-fns';
import { LucideDynamicIcon, LucidePlus } from '@lucide/angular';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmInputImports } from '@spartan-ng/helm/input';
import { HlmTextareaImports } from '@spartan-ng/helm/textarea';
import { TramaStore, resolveStatusEntry, statusTypeOf, type Issue, type Milestone, type Project } from '../../core';
import { ActorAvatar } from '../../shared/actor-avatar';
import { DatePicker } from '../../shared/date-picker';
import { V3SectionTitle } from '../../shared/v3';
import { MilestoneActions, isoFromDate } from '../milestones/milestone-actions';
import { ReleaseMenu } from '../milestones/release-menu';
import {
  dateOfDay,
  dayOf,
  fmtNum,
  todayDay,
  unitsOf,
  type MilestoneState,
  type MilestoneStats,
} from '../milestones/milestone-model';
import { MilestoneInfo } from '../milestones/milestone-stats';
import { dueText } from './project-burnup-model';
import { tasksQuery } from './project-tasks-link';

const OPEN_VISIBLE = 4;

const SQUARE: Record<MilestoneState, string> = {
  done: 'bg-status-done',
  active: 'bg-status-in-progress',
  overdue: 'bg-red',
  idle: 'bg-faint',
  empty: 'bg-faint',
};

type Bucket = 'done' | 'review' | 'progress' | 'todo';

interface Segment {
  key: Bucket;
  label: string;
  cls: string;
  /** Tasks. */
  count: number;
  /** Points, or tasks when the project has no estimates. */
  units: number;
}

interface Card {
  ms: Milestone;
  state: MilestoneState;
  stats: MilestoneStats;
  issues: readonly Issue[];
  open: readonly Issue[];
  segments: readonly Segment[];
  when: string;
  summary: string;
  shipped: string;
}

const BUCKET: Record<string, Bucket | undefined> = {
  done: 'done',
  in_review: 'review',
  waiting_input: 'progress',
  in_progress: 'progress',
  todo: 'todo',
  backlog: 'todo',
  draft: 'todo',
};

const SEGMENT_META: readonly { key: Bucket; label: string; cls: string }[] = [
  { key: 'done', label: 'Done', cls: 'bg-status-done' },
  { key: 'review', label: 'In review', cls: 'bg-delta-line' },
  { key: 'progress', label: 'In progress', cls: 'bg-status-in-progress' },
  { key: 'todo', label: 'Todo', cls: 'bg-line' },
];

/** The status types each bucket of the bar stands for (see `BUCKET`). */
const BUCKET_STATUS: Record<Bucket, readonly string[]> = {
  done: ['done'],
  review: ['in_review'],
  progress: ['in_progress', 'waiting_input'],
  todo: ['draft', 'backlog', 'todo'],
};

const OPEN_ORDER: Record<Bucket, number> = { progress: 0, review: 1, todo: 2, done: 3 };

@Component({
  selector: 'app-project-milestone-cards',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    RouterLink,
    HlmButtonImports,
    HlmInputImports,
    HlmTextareaImports,
    LucideDynamicIcon,
    ActorAvatar,
    DatePicker,
    ReleaseMenu,
    V3SectionTitle,
  ],
  host: { class: 'flex flex-col' },
  template: `
    <v3-section-title title="Releases" [caption]="caption()" class="pb-2.5">
      @if (canEdit()) {
        <button hlmBtn type="button" variant="ghost" class="h-[25px]" (click)="startAdd()">
          <svg [lucideIcon]="plusIcon" [size]="13" aria-hidden="true"></svg>
          Add release
        </button>
      }
    </v3-section-title>

    @for (c of cards(); track c.ms.id; let index = $index) {
      @let open = isOpen(c);
      @let shipped = c.state === 'done';
      <article
        class="group/release border-border relative border [&:not(:first-child)]:-mt-px"
        [class.bg-card]="open"
        [attr.aria-label]="c.ms.name"
      >
        <div class="flex min-w-0 flex-col" [class]="open ? 'gap-2.5 px-4 py-3.5' : shipped ? 'px-4 py-3' : 'gap-2 px-4 py-3'">
          <div class="flex min-w-0 items-center gap-2.5">
            @if (!shipped) {
              <span class="size-2.5 shrink-0" [class]="square[c.state]" aria-hidden="true"></span>
            }
            @if (renaming() === c.ms.id) {
              <input
                #nameField
                hlmInput
                class="h-7 min-w-0 flex-1 text-[13px]"
                aria-label="Release name"
                autocomplete="off"
                [value]="draft()"
                (input)="draft.set($any($event.target).value)"
                (keydown.enter)="commitRename(c.ms)"
                (keydown.escape)="cancelEdit($event)"
                (keydown)="$event.stopPropagation()"
                (blur)="commitRename(c.ms)"
              />
            } @else {
              <button
                type="button"
                class="shrink-0 text-left text-[15px] leading-5 font-semibold outline-none focus-visible:underline"
                [class]="shipped ? 'text-muted-foreground' : 'text-foreground'"
                [attr.aria-expanded]="open"
                (click)="toggle(c)"
              >
                {{ c.ms.name }}
              </button>
              @if (canEdit() && !shipped) {
                <app-date-picker
                  class="min-w-0"
                  [label]="'Target date of ' + c.ms.name"
                  triggerClass="text-faint hover:text-foreground hover:bg-transparent! -mx-1 min-w-0 rounded-none! px-1 font-mono text-[10.5px] leading-[13px]"
                  [value]="c.ms.targetDate"
                  (dateChange)="actions.setDate(c.ms, $event)"
                >
                  <span class="truncate">{{ c.when }}</span>
                </app-date-picker>
              } @else {
                <span class="text-faint min-w-0 truncate font-mono text-[10.5px] leading-[13px]">{{ shipped ? c.shipped : c.when }}</span>
              }
              <!-- The rest of the line opens and closes the card too (the name is the accessible toggle). -->
              <button
                type="button"
                tabindex="-1"
                aria-hidden="true"
                class="flex min-w-0 flex-1 items-center justify-end self-stretch outline-none"
                (click)="toggle(c)"
              >
                @if (shipped) {
                  <span class="text-muted-foreground shrink-0 font-mono text-[10.5px] leading-[13px]">{{ open ? 'Close summary' : 'Open summary →' }}</span>
                }
              </button>
            }
            @if (!shipped) {
              @if (c.issues.length) {
                <a
                  class="text-foreground shrink-0 font-mono text-[11px] leading-[14px] underline-offset-2 outline-none hover:underline focus-visible:underline"
                  [routerLink]="projectLink()"
                  [queryParams]="query(c)"
                  [attr.aria-label]="'Show the tasks of ' + c.ms.name"
                  >{{ c.summary }}</a
                >
              } @else {
                <span class="text-foreground shrink-0 font-mono text-[11px] leading-[14px]">{{ c.summary }}</span>
              }
            }
            @if (canEdit()) {
              <app-release-menu
                class="-my-1 -mr-1.5 opacity-0 group-hover/release:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 max-md:opacity-100"
                [ms]="c.ms"
                [index]="index"
                [count]="cards().length"
                (rename)="startRename(c.ms)"
                (describe)="startDescribe(c)"
              />
            }
          </div>

          @if (describing() === c.ms.id) {
            <textarea
              #descField
              hlmTextarea
              rows="2"
              class="min-h-0 resize-none text-[12.5px] leading-[18px]"
              aria-label="Release description"
              placeholder="What this release is for. Enter saves, Esc cancels."
              [value]="draft()"
              (input)="draft.set($any($event.target).value)"
              (keydown.enter)="commitDescribe($event, c.ms)"
              (keydown.escape)="cancelEdit($event)"
              (keydown)="$event.stopPropagation()"
              (blur)="commitDescribe(null, c.ms)"
            ></textarea>
          } @else if (open && c.ms.description) {
            <button
              type="button"
              class="text-muted-foreground text-left text-[12.5px] leading-[18px] whitespace-pre-line outline-none focus-visible:underline disabled:cursor-default"
              [class.mt-1.5]="shipped"
              [disabled]="!canEdit()"
              [attr.aria-label]="canEdit() ? 'Edit the description of ' + c.ms.name : null"
              (click)="startDescribe(c)"
            >
              {{ c.ms.description }}
            </button>
          }

          @if (!shipped) {
            @if (open) {
              <div class="flex h-1.5 w-full gap-0.5" role="img" [attr.aria-label]="c.summary">
                @for (s of c.segments; track s.key) {
                  <span class="h-1.5" [class]="s.cls" [style.flex]="s.units + ' 1 0'"></span>
                }
                @if (!c.segments.length) {
                  <span class="bg-line h-1.5 flex-1"></span>
                }
              </div>
              <div class="flex flex-wrap gap-4">
                @for (s of c.segments; track s.key) {
                  <a
                    class="text-faint hover:text-foreground inline-flex items-center gap-[5px] font-mono text-[10.5px] leading-[13px] outline-none focus-visible:underline"
                    [routerLink]="projectLink()"
                    [queryParams]="query(c, s.key)"
                  >
                    <span class="size-1.5" [class]="s.cls"></span>{{ s.label }} {{ s.count }}
                  </a>
                }
              </div>
            } @else {
              <div class="bg-line h-1 w-full" role="img" [attr.aria-label]="c.summary">
                <div class="bg-status-done h-1" [style.width.%]="c.stats.fraction * 100"></div>
              </div>
            }
          }
        </div>

        @if (open) {
          <div class="flex flex-col">
            @if (c.open.length) {
              <div class="border-border flex flex-col border-t">
                @for (i of c.open.slice(0, openVisible); track i.id) {
                  <ng-container [ngTemplateOutlet]="task" [ngTemplateOutletContext]="{ $implicit: i }" />
                }
              </div>
              <a
                class="text-muted-foreground hover:text-foreground px-4 py-2.5 text-left font-mono text-[10.5px] leading-[13px] outline-none focus-visible:underline"
                [routerLink]="projectLink()"
                [queryParams]="query(c)"
              >
                @if (c.open.length > openVisible) {
                  + {{ c.open.length - openVisible }} more open ·
                }
                view all {{ c.issues.length }}
              </a>
            } @else {
              <p class="text-faint border-border border-t px-4 py-3 font-mono text-[10.5px]">
                @if (c.issues.length) {
                  Nothing open.
                  <a class="hover:text-foreground underline underline-offset-2" [routerLink]="projectLink()" [queryParams]="query(c)">View all {{ c.issues.length }}</a>
                } @else {
                  No tasks in this release. Set it from a task's Release property.
                }
              </p>
            }
          </div>
        }
      </article>
    }

    @if (adding()) {
      <div class="border-border flex min-h-[46px] items-center gap-2.5 border px-4 py-2 [&:not(:first-child)]:-mt-px">
        <span class="bg-faint size-2.5 shrink-0" aria-hidden="true"></span>
        <input
          #newField
          hlmInput
          class="h-7 min-w-0 flex-1 text-[13px]"
          placeholder="Release name, Enter to add"
          aria-label="New release name"
          autocomplete="off"
          [value]="newName()"
          (input)="newName.set($any($event.target).value)"
          (keydown.enter)="add()"
          (keydown.escape)="closeAdd($event)"
          (keydown)="$event.stopPropagation()"
        />
        <app-date-picker
          class="shrink-0"
          label="Target date of the new release"
          align="end"
          triggerClass="h-7 px-2 font-mono text-[10.5px] rounded-none!"
          [value]="newDateIso()"
          (dateChange)="newDate.set($event)"
        >
          <span [class]="newDate() ? 'text-foreground' : 'text-faint'">{{ newDateText() }}</span>
        </app-date-picker>
        <button hlmBtn type="button" size="sm" class="h-7" [disabled]="!newName().trim()" (click)="add()">Add</button>
        <button hlmBtn type="button" variant="ghost" size="sm" class="h-7" (click)="closeAdd()">Cancel</button>
      </div>
    } @else if (!cards().length) {
      <p class="text-faint border-border border px-4 py-3 font-mono text-[10.5px]">No releases yet.</p>
    }

    <ng-template #task let-i>
      <a
        class="border-border hover:bg-hover flex h-[33.5px] items-center gap-2.5 border-b px-4 outline-none focus-visible:underline"
        [routerLink]="['/', slug(), 'tasks', i.key]"
      >
        <span class="size-[7px] shrink-0" [style.background]="statusColor(i)" aria-hidden="true"></span>
        <span class="text-faint w-16 shrink-0 font-mono text-[10.5px] leading-[13px]">{{ i.key }}</span>
        <span class="text-foreground min-w-0 flex-1 truncate text-[13px] leading-4">{{ i.title }}</span>
        @if (i.threadUrl) {
          <span class="bg-delta-line size-[7px] shrink-0" title="Delta thread linked"></span>
        } @else {
          <span class="outline-faint size-[7px] shrink-0 outline-1 -outline-offset-[0.5px]" title="No Delta thread"></span>
        }
        @if (i.assigneeId) {
          <app-actor-avatar [actor]="{ type: 'user', id: i.assigneeId }" [size]="20" />
        } @else {
          <span class="size-5 shrink-0"></span>
        }
      </a>
    </ng-template>

  `,
})
export class ProjectMilestoneCards {
  private readonly store = inject(TramaStore);
  private readonly info = inject(MilestoneInfo);
  protected readonly actions = inject(MilestoneActions);

  readonly project = input.required<Project>();

  protected readonly square = SQUARE;
  protected readonly openVisible = OPEN_VISIBLE;
  protected readonly plusIcon = LucidePlus;

  protected readonly canEdit = computed(() => this.store.allowed('manageProjects'));

  /** The release being renamed / described in place (one at a time), and the text being typed. */
  protected readonly renaming = signal<string | null>(null);
  protected readonly describing = signal<string | null>(null);
  protected readonly draft = signal('');
  private skipBlur = false;

  /** The "Add release" row. */
  protected readonly adding = signal(false);
  protected readonly newName = signal('');
  protected readonly newDate = signal<Date | null>(null);
  protected readonly newDateIso = computed(() => this.newDate()?.toISOString());
  protected readonly newDateText = computed(() => {
    const d = this.newDate();
    return d ? format(d, 'MMM d') : 'Target date';
  });

  private readonly nameField = viewChild<ElementRef<HTMLInputElement>>('nameField');
  private readonly descField = viewChild<ElementRef<HTMLTextAreaElement>>('descField');
  private readonly newField = viewChild<ElementRef<HTMLInputElement>>('newField');

  constructor() {
    effect(() => {
      const el = this.nameField()?.nativeElement;
      if (el) (el.focus(), el.select());
    });
    effect(() => this.descField()?.nativeElement.focus());
    effect(() => this.newField()?.nativeElement.focus());
  }

  protected readonly slug = computed(() => this.store.slug() ?? '');
  protected readonly projectLink = computed(() => ['/', this.slug(), 'projects', this.project().id]);

  /** Cards the reader opened (true) or closed (false); the rest follows the default. */
  private readonly toggled = signal<Readonly<Record<string, boolean>>>({});

  private readonly nextId = computed(() => this.info.nextByProject().get(this.project().id)?.ms.id);

  protected readonly cards = computed<readonly Card[]>(() => {
    const p = this.project();
    const list = this.store.milestonesByProject().get(p.id) ?? [];
    const stats = this.info.stats();
    const states = this.info.states();
    const points = this.info.pointsByProject().get(p.id) ?? false;
    const entries = this.store.settings().statuses.issue;
    const byMs = this.store.issuesByMilestone();
    const today = todayDay();
    return list.map((ms) => {
      const s = stats.get(ms.id)!;
      const state = states.get(ms.id) ?? 'idle';
      const issues = byMs.get(ms.id) ?? [];
      const seg = new Map<Bucket, Segment>();
      const open: { issue: Issue; bucket: Bucket }[] = [];
      for (const i of issues) {
        const type = statusTypeOf(entries, i.status);
        const bucket = type ? BUCKET[type] : undefined;
        if (!bucket) continue;
        const meta = SEGMENT_META.find((m) => m.key === bucket)!;
        const cur = seg.get(bucket) ?? { ...meta, count: 0, units: 0 };
        cur.count++;
        cur.units += unitsOf(i, points);
        seg.set(bucket, cur);
        if (bucket !== 'done') open.push({ issue: i, bucket });
      }
      open.sort((a, b) => OPEN_ORDER[a.bucket] - OPEN_ORDER[b.bucket]);
      const day = ms.targetDate ? dayOf(ms.targetDate) : null;
      const date = day === null ? null : format(dateOfDay(day), 'MMM d');
      const planned = state === 'idle' || state === 'empty';
      const when =
        day === null
          ? 'no target date'
          : planned
            ? `${date} · planned`
            : `${date} · ${dueText(day - today)}`;
      const summary = !s.issues
        ? 'No tasks'
        : s.points
          ? `${fmtNum(s.completed)} of ${fmtNum(s.scope)} pts · ${s.doneIssues}/${s.issues} tasks`
          : `${s.doneIssues}/${s.issues} tasks`;
      const finished = issues
        .map((i) => i.completedAt)
        .filter((d): d is string => !!d)
        .sort()
        .pop();
      const shippedOn = finished ? format(dateOfDay(dayOf(finished)), 'MMM d') : date;
      const threads = issues.filter((i) => !!i.threadUrl).length;
      const shipped = [
        shippedOn ? `Shipped ${shippedOn}` : 'Shipped',
        `${s.issues} ${s.issues === 1 ? 'task' : 'tasks'}`,
        `${threads} ${threads === 1 ? 'thread' : 'threads'} recorded`,
      ].join(' · ');
      return {
        ms,
        state,
        stats: s,
        issues,
        open: open.map((o) => o.issue),
        segments: SEGMENT_META.map((m) => seg.get(m.key)).filter((x): x is Segment => !!x),
        when,
        summary,
        shipped,
      };
    });
  });

  protected readonly caption = computed(() => {
    const cards = this.cards();
    if (!cards.length) return '';
    const shipped = cards.filter((c) => c.state === 'done').length;
    return shipped ? `${cards.length} · ${shipped} shipped` : String(cards.length);
  });

  protected isOpen(c: Card): boolean {
    return this.toggled()[c.ms.id] ?? c.ms.id === this.nextId();
  }

  protected toggle(c: Card): void {
    this.toggled.update((t) => ({ ...t, [c.ms.id]: !this.isOpen(c) }));
  }

  protected statusColor(i: Issue): string {
    return resolveStatusEntry(this.store.settings().statuses.issue, i.status)?.color ?? '#8c9096';
  }

  /** The project's Tasks tab, filtered by this milestone (and by the status bucket when given). */
  protected query(c: Card, bucket?: Bucket): Params {
    return tasksQuery({ milestone: c.ms.id, status: bucket ? BUCKET_STATUS[bucket] : [] });
  }

  // ───────────────────────── editing ─────────────────────────

  protected startAdd(): void {
    this.newName.set('');
    this.newDate.set(null);
    this.adding.set(true);
  }

  protected closeAdd(event?: Event): void {
    event?.stopPropagation();
    this.adding.set(false);
  }

  /** Enter adds the release and keeps the row open for the next one. */
  protected async add(): Promise<void> {
    const name = this.newName().trim();
    if (!name) return;
    const date = this.newDate();
    this.newName.set('');
    this.newDate.set(null);
    await this.actions.create(this.project().id, name, date ? isoFromDate(date) : undefined);
    this.newField()?.nativeElement.focus();
  }

  protected startRename(ms: Milestone): void {
    this.describing.set(null);
    this.draft.set(ms.name);
    this.renaming.set(ms.id);
  }

  protected commitRename(ms: Milestone): void {
    if (this.renaming() !== ms.id || this.skipBlur) return;
    this.renaming.set(null);
    this.actions.rename(ms, this.draft());
  }

  protected startDescribe(c: Card): void {
    if (!this.canEdit()) return;
    this.renaming.set(null);
    this.draft.set(c.ms.description ?? '');
    this.describing.set(c.ms.id);
    if (!this.isOpen(c)) this.toggle(c);
  }

  /** Enter saves (Shift+Enter is a new line); blur saves too. */
  protected commitDescribe(event: Event | null, ms: Milestone): void {
    if (event instanceof KeyboardEvent && event.shiftKey) return;
    event?.preventDefault();
    if (this.describing() !== ms.id || this.skipBlur) return;
    this.describing.set(null);
    if (this.draft().trim() !== (ms.description ?? '').trim()) this.actions.setDescription(ms, this.draft());
  }

  /** Esc leaves the field without saving (its blur must not save either). */
  protected cancelEdit(event: Event): void {
    event.stopPropagation();
    this.skipBlur = true;
    this.renaming.set(null);
    this.describing.set(null);
    queueMicrotask(() => (this.skipBlur = false));
  }

}
