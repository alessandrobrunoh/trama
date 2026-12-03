import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import {
  LucideCornerDownRight,
  LucideDynamicIcon,
  LucideEye,
  LucideGitPullRequest,
  LucideLink2Off,
  LucideMessageCircleQuestionMark,
  LucideTriangleAlert,
  type LucideIconInput,
} from '@lucide/angular';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import { TramaStore, relativeTime, statusTypeOf, type Artifact, type Issue } from '../../core';
import { usePageShortcuts } from '../../core/keyboard';
import { SessionStore } from '../../core/session/session.store';
import { UiStore } from '../../core/stores/ui.store';
import { PageHeader } from '../../shared/page-header';
import { Kbd } from '../../shared/kbd';
import { V3SectionTitle, V3Status, V3Thread } from '../../shared/v3';
import { HlmButton } from '@spartan-ng/helm/button';

/** One "Working on now" card: a started task of mine (in progress, waiting input or in review). */
interface FocusCard {
  issue: Issue;
  projectName: string;
  projectColor: string;
  subtasks: { done: number; total: number; threaded: number };
  pr?: Artifact;
  next: { icon: LucideIconInput; text: string };
  due?: { text: string; urgent: boolean };
  record?: { id: string; text: string; at?: string };
}

/** One "Needs you" row: something only the reader can do. */
interface NeedRow {
  id: string;
  icon: LucideIconInput;
  tone: string;
  title: string;
  detail: string;
  issue?: Issue;
  projectName?: string;
  projectColor?: string;
  preview?: string;
  action: string;
  keys: string;
  run: () => void;
}

const OPEN_PR_STATES = new Set(['draft', 'open']);

/** The started status types "Working on now" shows, in card order. */
const WORKING_ORDER: readonly string[] = ['in_progress', 'waiting_input', 'in_review'];

/** "due today", "due tomorrow", "due in 3 days", "overdue 2 days". */
function dueText(
  iso: string | undefined,
  now: Date,
): { text: string; urgent: boolean } | undefined {
  if (!iso) return undefined;
  const days = differenceInCalendarDays(parseISO(iso), now);
  if (days < 0) return { text: `overdue ${-days} day${days === -1 ? '' : 's'}`, urgent: true };
  if (days === 0) return { text: 'due today', urgent: true };
  if (days === 1) return { text: 'due tomorrow', urgent: true };
  return { text: `due in ${days} days`, urgent: false };
}

/** "th_8f2a19" from a Delta thread URL (its last path segment, shortened). */
function threadId(url: string): string {
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
    return seg.length > 12 ? `th_${seg.slice(-6)}` : seg || 'thread';
  } catch {
    return 'thread';
  }
}

/**
 * `/:workspace/overview` (Home, v3 · 02): a personal start page. What I am working on now, with each task's Delta
 * thread record; what is next for me by due date; and the few things only I can do. Status is always moved by
 * people.
 *
 * Keyboard: J/K (or ↑/↓) move through cards and rows, ↵ opens the focused task or runs its Open, and each "Needs you"
 * key (⇧R, D, ?) runs the action of the focused row; ↵, ⇧R and D fall back to the first row offering them. `?` without
 * a focused "How" row still opens the shortcuts list.
 */
@Component({
  selector: 'app-home-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    HlmButton,
    Kbd,
    LucideDynamicIcon,
    PageHeader,
    RouterLink,
    V3SectionTitle,
    V3Status,
    V3Thread,
  ],
  host: { class: 'block min-h-full' },
  template: `
    <app-page-header class="hidden md:block" title="Home" />

    <main class="flex flex-col gap-7 px-4 pt-3 pb-8 md:hidden">
      <header class="flex flex-col gap-2">
        <p class="font-title text-[15px] leading-5 text-muted-foreground italic">
          {{ mobileDateLine() }}
        </p>
        <h1 class="font-title text-[24px] leading-[1.15] text-foreground">{{ mobileSummary() }}</h1>
      </header>

      <section class="flex min-w-0 flex-col gap-2.5" aria-label="Needs you">
        <div class="flex items-center justify-between gap-3">
          <h2 class="font-mono text-[12px] font-semibold tracking-[0.08em] text-foreground uppercase">
            Needs you <span class="text-faint">{{ needs().length }}</span>
          </h2>
          @if (needs().length > 1) {
            <span class="shrink-0 font-mono text-[10px] text-muted-foreground" aria-hidden="true">
              swipe →
            </span>
          }
        </div>
        @if (needs().length) {
          <div
            class="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1"
            aria-label="Items that need your attention"
          >
            @for (n of needs(); track n.id) {
              <article
                class="bg-card flex w-[min(84vw,340px)] shrink-0 snap-start flex-col gap-2 border border-border p-3"
              >
                <div class="flex min-w-0 items-center gap-2 font-mono text-[10px] leading-4">
                  <span class="shrink-0 text-muted-foreground">{{ n.issue?.key ?? 'TRAMA' }}</span>
                  @if (n.projectName) {
                    <span class="size-1.5 shrink-0" [style.background]="n.projectColor"></span>
                    <span class="min-w-0 flex-1 truncate text-faint">{{ n.projectName }}</span>
                  } @else {
                    <span class="flex-1"></span>
                  }
                  <span class="shrink-0 text-faint">{{ ago(n.issue?.updatedAt) }}</span>
                </div>
                <a
                  class="font-sans line-clamp-2 text-[18px] leading-6 text-foreground hover:underline"
                  [routerLink]="n.issue ? ['/', slug(), 'tasks', n.issue.key] : ['/', slug(), 'inbox']"
                >
                  {{ n.issue?.title ?? n.title }}
                </a>
                <div class="border-l-[3px] border-primary bg-primary/10 px-3 py-2">
                  <p class="mb-1 font-mono text-[10px] leading-4 text-primary uppercase">
                    {{
                      n.action === 'Move'
                        ? 'PR ready'
                        : n.action === 'How'
                          ? 'Thread needed'
                          : n.issue
                            ? 'Agent question'
                            : 'Needs attention'
                    }}
                  </p>
                  <p class="line-clamp-2 text-[14px] leading-5 text-foreground">
                    {{ n.preview ?? n.detail }}
                  </p>
                </div>
                <div class="flex items-center gap-2">
                  <button
                    type="button"
                    class="min-h-9 border border-primary bg-primary px-3 text-sm font-medium text-primary-foreground"
                    (click)="n.run()"
                  >
                    {{ n.action }}
                  </button>
                  @if (n.issue) {
                    <a
                      class="inline-flex min-h-9 items-center border border-border px-3 text-sm text-foreground"
                      [routerLink]="['/', slug(), 'tasks', n.issue.key]"
                    >Open</a>
                  }
                </div>
              </article>
            }
          </div>
        } @else {
          <p class="border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">
            Nothing needs you right now.
          </p>
        }
      </section>

      <section class="flex flex-col" aria-label="Running tasks">
        <div class="flex min-h-10 items-center justify-between border-b border-border">
          <h2 class="font-mono text-[12px] font-semibold tracking-[0.08em] text-foreground uppercase">
            Running <span class="text-faint">{{ running().length }}</span>
          </h2>
          <a
            class="inline-flex min-h-10 items-center gap-1 font-mono text-[11px] text-delta"
            [routerLink]="['/', slug(), 'all-workspaces']"
          >All workspaces →</a>
        </div>
        <ul class="flex flex-col">
          @for (i of running().slice(0, 10); track i.id) {
            <li class="border-b border-border">
              <a
                class="flex min-h-[68px] items-center gap-3 py-2.5"
                [routerLink]="['/', slug(), 'tasks', i.key]"
              >
                <span class="size-2 shrink-0 rounded-full bg-primary" aria-hidden="true"></span>
                <span class="flex min-w-0 flex-1 flex-col gap-1">
                  <span class="truncate text-[15px] leading-5 text-foreground">{{ i.title }}</span>
                  <span class="flex min-w-0 items-center gap-2 font-mono text-[10px] leading-4">
                    <span class="shrink-0 text-muted-foreground">{{ i.key }}</span>
                    <span class="size-1.5 shrink-0 bg-delta" aria-hidden="true"></span>
                    <span class="min-w-0 truncate text-muted-foreground">{{ assigneeName(i) }}</span>
                  </span>
                </span>
                <span class="shrink-0 font-mono text-[10px] text-faint">{{ ago(i.updatedAt) }}</span>
              </a>
            </li>
          } @empty {
            <li class="border-b border-border py-3 text-sm text-muted-foreground">
              No tasks are running right now.
            </li>
          }
        </ul>
      </section>
    </main>

    <div class="hidden flex-col gap-5 px-4 pt-4 pb-8 sm:gap-[26px] sm:pt-7 sm:px-10 md:flex">
      <!-- greeting -->
      <header class="flex flex-col gap-1.5">
        <p class="font-title text-muted-foreground text-[14px] leading-[14px] italic">
          {{ dateLine() }}
        </p>
        <h1
          class="font-title text-foreground text-[28px] leading-[32px] tracking-[-0.5px] sm:text-[34px] sm:leading-[36px]"
        >
          {{ greeting() }}
        </h1>
        <p class="text-muted-foreground text-[13px] leading-[18px] sm:text-[14px] sm:leading-4">
          {{ summary() }}
        </p>
      </header>

      <!-- working on now -->
      <section class="flex flex-col gap-3" aria-label="Working on now">
        <v3-section-title title="Working on now" caption="your tasks in progress or in review" />
        @if (cards().length) {
          <div class="grid grid-cols-1 gap-5 lg:grid-cols-2">
            @for (c of cards(); track c.issue.id) {
              <article
                class="bg-card flex min-w-0 flex-col gap-3 border p-3.5 sm:gap-4 sm:p-[22px]"
                [class]="
                  focused() === 'card:' + c.issue.id ? 'border-border-strong' : 'border-border'
                "
                [attr.data-row-id]="'card:' + c.issue.id"
              >
                <div class="flex items-center gap-2.5 font-mono text-[11px] leading-[14px]">
                  <span class="text-muted-foreground">{{ c.issue.key }}</span>
                  @if (c.projectName) {
                    <span
                      class="size-2 shrink-0"
                      [style.background]="c.projectColor"
                      aria-hidden="true"
                    ></span>
                    <span class="text-faint truncate">{{ c.projectName }}</span>
                  }
                  <span class="flex-1"></span>
                  <v3-status [status]="c.issue.status" />
                </div>
                <a
                  class="font-title text-foreground line-clamp-2 text-[18px] leading-[22px] hover:underline hover:decoration-1 hover:underline-offset-4 sm:text-[24px] sm:leading-[24px]"
                  [routerLink]="['/', slug(), 'tasks', c.issue.key]"
                  >{{ c.issue.title }}</a
                >
                <div class="flex flex-col gap-1.5">
                  <div class="flex gap-2 font-mono text-[10.5px] leading-[13px] uppercase">
                    <span class="text-foreground">
                      @if (c.subtasks.total) {
                        Subtasks · {{ c.subtasks.done }} of {{ c.subtasks.total }} done
                      } @else {
                        No subtasks
                      }
                    </span>
                    <span class="flex-1"></span>
                    @if (c.subtasks.total) {
                      <span class="text-faint normal-case"
                        >{{ c.subtasks.threaded }} with their own thread</span
                      >
                    } @else if (c.pr) {
                      <span class="text-faint normal-case">PR {{ prLabel(c.pr) }}</span>
                    }
                  </div>
                  <div class="bg-secondary h-1">
                    <div
                      class="bg-status-done h-1"
                      [style.width.%]="
                        c.subtasks.total ? (c.subtasks.done / c.subtasks.total) * 100 : 0
                      "
                    ></div>
                  </div>
                </div>
                @if (c.record; as r) {
                  <div
                    class="border-delta-line bg-delta-line/5 hidden flex-col gap-1.5 border px-3.5 py-2.5 sm:flex"
                  >
                    <div class="flex gap-2 font-mono text-[10px] leading-[13px]">
                      <span class="text-delta">DELTA THREAD</span>
                      <span class="text-faint">{{ r.id }}</span>
                      <span class="flex-1"></span>
                      @if (r.at) {
                        <span class="text-faint">recorded {{ ago(r.at) }}</span>
                      }
                    </div>
                    <p class="line-clamp-2 text-[13px] leading-[18px] text-[#c9cbcf]">
                      {{ r.text }}
                    </p>
                  </div>
                  <details class="border-delta-line bg-delta-line/5 border px-3.5 py-2 sm:hidden">
                    <summary class="text-delta min-h-9 cursor-pointer py-2 font-mono text-[10px]">
                      Latest thread update · {{ r.id }} · {{ ago(r.at ?? c.issue.updatedAt) }}
                    </summary>
                    <p class="pb-2 text-[13px] leading-[18px] text-[#c9cbcf]">{{ r.text }}</p>
                    @if (c.issue.threadUrl) {
                      <a
                        class="text-delta inline-flex min-h-11 items-center text-[12px] underline underline-offset-2"
                        [href]="c.issue.threadUrl"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open Delta thread
                      </a>
                    }
                  </details>
                } @else {
                  <div
                    class="border-border hidden flex-col gap-1.5 border border-dashed px-3.5 py-2.5 sm:flex"
                  >
                    <span class="text-faint font-mono text-[10px] leading-[13px]"
                      >NO DELTA THREAD</span
                    >
                    <p class="text-muted-foreground text-[13px] leading-[18px]">
                      Run
                      <span class="text-foreground font-mono text-[12px]"
                        >/trama {{ c.issue.key }}</span
                      >
                      in a Delta thread to link it.
                    </p>
                  </div>
                }
                <div class="flex items-center gap-2.5">
                  <svg
                    [lucideIcon]="c.next.icon"
                    [size]="14"
                    class="text-muted-foreground shrink-0"
                  ></svg>
                  <span class="text-foreground min-w-0 truncate text-[13px] leading-[18px]">{{
                    c.next.text
                  }}</span>
                  <span class="flex-1"></span>
                  @if (c.due; as d) {
                    <span
                      class="font-mono text-[10.5px] whitespace-nowrap"
                      [class]="d.urgent ? 'text-red' : 'text-muted-foreground'"
                      >{{ d.text }}</span
                    >
                  }
                  <a
                    hlmBtn
                    variant="outline"
                    size="sm"
                    [routerLink]="['/', slug(), 'tasks', c.issue.key]"
                    >Open <app-kbd keys="enter"
                  /></a>
                </div>
              </article>
            }
          </div>
        } @else {
          <div
            class="border-border text-muted-foreground border border-dashed px-[22px] py-6 text-[13px]"
          >
            Nothing in progress. Pick something from Up next and move it to In progress when you
            start.
          </div>
        }
      </section>

      <!-- up next + needs you -->
      <div class="grid grid-cols-1 gap-8 lg:grid-cols-2">
        <section class="flex min-w-0 flex-col gap-2" aria-label="Up next">
          <v3-section-title title="Up next" caption="assigned to you · by due date" />
          <ul class="border-border border-t">
            @for (i of upNext(); track i.id) {
              <li>
                <a
                  class="border-border hover:bg-hover flex items-center gap-3.5 border-b px-1 py-[11px]"
                  [class.bg-hover]="focused() === 'next:' + i.id"
                  [attr.data-row-id]="'next:' + i.id"
                  [routerLink]="['/', slug(), 'tasks', i.key]"
                >
                  <span
                    class="w-[58px] shrink-0 font-mono text-[10.5px] uppercase"
                    [class]="dueTone(i)"
                    >{{ dueLabel(i) }}</span
                  >
                  <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span class="text-foreground truncate text-[13.5px] leading-[18px]">{{
                      i.title
                    }}</span>
                    <span class="text-faint truncate font-mono text-[10px] leading-[12px]"
                      >{{ i.key }}{{ projectSuffix(i) }}</span
                    >
                  </span>
                  <v3-thread [issue]="i" [label]="i.threadUrl ? 'Thread' : null" />
                </a>
              </li>
            } @empty {
              <li class="text-muted-foreground border-border border-b px-1 py-[11px] text-[13px]">
                Nothing else assigned to you.
              </li>
            }
          </ul>
        </section>

        <section class="flex min-w-0 flex-col gap-2" aria-label="Needs you">
          <v3-section-title title="Needs you" caption="things only you can do" />
          <ul class="border-border border-t">
            @for (n of needs(); track n.id) {
              <li
                class="border-border flex items-center gap-3 border-b px-1 py-2.5"
                [class.bg-hover]="focused() === 'need:' + n.id"
                [attr.data-row-id]="'need:' + n.id"
              >
                <span
                  class="bg-card border-border flex size-7 shrink-0 items-center justify-center border"
                >
                  <svg [lucideIcon]="n.icon" [size]="14" [class]="n.tone"></svg>
                </span>
                <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span class="text-foreground truncate text-[13.5px] leading-[18px]">{{
                    n.title
                  }}</span>
                  <span class="text-faint truncate text-[12px] leading-[15px]">{{ n.detail }}</span>
                </span>
                <button hlmBtn variant="outline" type="button" (click)="n.run()">
                  {{ n.action }} <app-kbd [keys]="n.keys" />
                </button>
              </li>
            } @empty {
              <li class="text-muted-foreground border-border border-b px-1 py-2.5 text-[13px]">
                Nothing needs you right now.
              </li>
            }
          </ul>
        </section>
      </div>
    </div>
  `,
})
export class HomePage {
  protected readonly store = inject(TramaStore);
  private readonly session = inject(SessionStore);
  private readonly router = inject(Router);
  private readonly ui = inject(UiStore);

  /** Refreshed every minute so "due" and "recorded" stay current. */
  protected readonly now = signal(new Date());
  /** The card or row J/K focused (`card:<id>`, `next:<id>`, `need:<id>`). */
  protected readonly focused = this.ui.focusedRowId;

  constructor() {
    // Start without a focused row, so keys never act on a row picked on an earlier visit.
    this.ui.setFocusedRow(null);
    const tick = setInterval(() => this.now.set(new Date()), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(tick));

    usePageShortcuts([
      {
        keys: 'enter',
        label: 'Run Open on the focused row',
        when: () => !!this.needFor('enter', false),
        run: () => this.needFor('enter', false)!.run(),
      },
      {
        keys: 'shift+r',
        label: 'Move the task with an open PR to In review',
        when: () => !!this.needFor('shift+r', true),
        run: () => this.needFor('shift+r', true)!.run(),
      },
      {
        keys: 'd',
        label: 'Open the details of a CI failure or conflict',
        when: () => !!this.needFor('d', true),
        run: () => this.needFor('d', true)!.run(),
      },
      {
        keys: '?',
        label: 'How to link a thread (focused row)',
        when: () => !!this.needFor('?', false),
        run: () => this.needFor('?', false)!.run(),
      },
    ]);
  }

  /**
   * The "Needs you" row a key acts on: the focused row when it offers that key; with no "Needs you" row focused,
   * and when `fallback`, the first row offering it.
   */
  private needFor(keys: string, fallback: boolean): NeedRow | undefined {
    const focused = this.focused();
    const rows = this.needs();
    const current = rows.find((n) => `need:${n.id}` === focused);
    if (current) return current.keys === keys ? current : undefined;
    return fallback ? rows.find((n) => n.keys === keys) : undefined;
  }

  protected readonly slug = computed(() => this.store.workspace()?.slug ?? '');
  private readonly typeOf = (i: Issue) =>
    statusTypeOf(this.store.settings().statuses.issue, i.status) ?? i.status;

  /** My open tasks (not draft / done / canceled). */
  private readonly mine = computed(() => {
    const me = this.session.user()?.id;
    if (!me) return [];
    return this.store
      .issues()
      .filter(
        (i) => i.assigneeId === me && !['draft', 'done', 'canceled'].includes(this.typeOf(i)),
      );
  });

  private readonly working = computed(() =>
    this.mine()
      .filter((i) => WORKING_ORDER.includes(this.typeOf(i)))
      .sort(
        (a, b) =>
          WORKING_ORDER.indexOf(this.typeOf(a)) - WORKING_ORDER.indexOf(this.typeOf(b)) ||
          b.updatedAt.localeCompare(a.updatedAt),
      ),
  );

  protected readonly running = computed(() =>
    this.store
      .issues()
      .filter((i) => this.typeOf(i) === 'in_progress')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  );

  private readonly childrenOf = computed(() => {
    const map = new Map<string, Issue[]>();
    for (const i of this.store.issues()) {
      if (!i.parentId) continue;
      const list = map.get(i.parentId) ?? [];
      list.push(i);
      map.set(i.parentId, list);
    }
    return map;
  });

  private openPr(issue: Issue): Artifact | undefined {
    return (this.store.artifactsByIssue().get(issue.id) ?? []).find(
      (a) =>
        (a.kind === 'pull_request' || a.kind === 'merge_request') && OPEN_PR_STATES.has(a.state),
    );
  }

  protected readonly cards = computed<FocusCard[]>(() => {
    const now = this.now();
    const projects = this.store.projectById();
    const comments = this.store.commentsBySubject();
    return this.working()
      .slice(0, 2)
      .map((issue) => {
        const project = issue.projectId ? projects.get(issue.projectId) : undefined;
        const kids = (this.childrenOf().get(issue.id) ?? []).filter(
          (k) => this.typeOf(k) !== 'canceled',
        );
        const done = kids.filter((k) => this.typeOf(k) === 'done').length;
        const nextKid = kids
          .filter((k) => this.typeOf(k) !== 'done')
          .sort(
            (a, b) =>
              (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.number - b.number,
          )[0];
        const inReview = this.typeOf(issue) === 'in_review';
        const waiting = this.typeOf(issue) === 'waiting_input';
        const pr = this.openPr(issue);
        const latest = (comments.get(`issue:${issue.id}`) ?? []).at(-1);
        return {
          issue,
          projectName: project?.name ?? '',
          projectColor: project?.color ?? '#8c9096',
          subtasks: {
            done,
            total: kids.length,
            threaded: kids.filter((k) => !!k.threadUrl).length,
          },
          pr,
          next: inReview
            ? {
                icon: LucideEye,
                text: pr ? `Waiting for review on PR ${this.prLabel(pr)}` : 'Waiting for review',
              }
            : waiting
              ? { icon: LucideMessageCircleQuestionMark, text: 'Waiting for your answer' }
              : nextKid
                ? { icon: LucideCornerDownRight, text: `Next: ${nextKid.key} ${nextKid.title}` }
                : {
                    icon: LucideCornerDownRight,
                    text: pr ? 'PR open: move it to In review when ready' : 'No open subtasks',
                  },
          due: dueText(nextKid?.dueDate ?? issue.dueDate, now),
          record: issue.threadUrl
            ? {
                id: threadId(issue.threadUrl),
                text: latest
                  ? latest.body.replace(/\s+/g, ' ').slice(0, 220)
                  : 'Linked. The record fills in on the next trama sync.',
                at: latest?.createdAt,
              }
            : undefined,
        };
      });
  });

  protected readonly upNext = computed(() => {
    const working = new Set(this.working().map((i) => i.id));
    return this.mine()
      .filter((i) => !working.has(i.id) && !i.parentId)
      .sort(
        (a, b) =>
          (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') ||
          b.updatedAt.localeCompare(a.updatedAt),
      )
      .slice(0, 5);
  });

  protected readonly needs = computed<NeedRow[]>(() => {
    const rows: NeedRow[] = [];
    const projects = this.store.projectById();
    const comments = this.store.commentsBySubject();
    const mobileIssue = (issue: Issue): Pick<NeedRow, 'issue' | 'projectName' | 'projectColor' | 'preview'> => {
      const project = issue.projectId ? projects.get(issue.projectId) : undefined;
      const latest = comments.get(`issue:${issue.id}`)?.at(-1);
      return {
        issue,
        projectName: project?.name,
        projectColor: project?.color,
        preview: latest?.body.replace(/\s+/g, ' ').slice(0, 180),
      };
    };
    for (const issue of this.working()) {
      if (this.typeOf(issue) === 'waiting_input') {
        rows.push({
          id: `input:${issue.id}`,
          icon: LucideMessageCircleQuestionMark,
          tone: 'text-status-waiting-input',
          title: `${issue.key} is waiting for your answer`,
          detail: 'Answer the question in its thread or on the task.',
          ...mobileIssue(issue),
          action: 'Open',
          keys: 'enter',
          run: () => void this.router.navigate(['/', this.slug(), 'tasks', issue.key]),
        });
        continue;
      }
      if (this.typeOf(issue) !== 'in_progress') continue;
      if (this.openPr(issue)) {
        rows.push({
          id: `pr:${issue.id}`,
          icon: LucideGitPullRequest,
          tone: 'text-status-done',
          title: `${issue.key} has an open PR`,
          detail: "Move it to In review when you're ready.",
          ...mobileIssue(issue),
          action: 'Move',
          keys: 'shift+r',
          run: () => void this.store.updateIssue(issue.id, { status: 'in_review' }),
        });
      }
      if (!issue.threadUrl) {
        rows.push({
          id: `thread:${issue.id}`,
          icon: LucideLink2Off,
          tone: 'text-status-in-progress',
          title: `${issue.key} is in progress without a thread`,
          detail: `Run /trama ${issue.key} in its Delta thread to link it.`,
          ...mobileIssue(issue),
          action: 'How',
          keys: '?',
          run: () => void this.router.navigate(['/', this.slug(), 'connect']),
        });
      }
    }
    for (const a of this.store.openAttention()) {
      const issue = a.issueId ? this.store.issueById().get(a.issueId) : undefined;
      const review = a.kind === 'review_requested';
      rows.push({
        id: a.id,
        icon: review ? LucideEye : LucideTriangleAlert,
        tone: review ? 'text-delta-line' : 'text-status-in-progress',
        title: a.title,
        detail: issue ? `${issue.key} · ${issue.title}` : a.detail,
        ...(issue ? mobileIssue(issue) : {}),
        preview: a.detail,
        action: review ? 'Open' : 'Details',
        keys: review ? 'enter' : 'd',
        run: () =>
          void this.router.navigate(
            issue ? ['/', this.slug(), 'tasks', issue.key] : ['/', this.slug(), 'inbox'],
          ),
      });
    }
    return rows.slice(0, 5);
  });

  protected readonly dateLine = computed(() => format(this.now(), 'EEEE, MMMM d'));

  protected readonly mobileDateLine = computed(() => format(this.now(), 'EEEE, MMM d'));

  protected readonly mobileSummary = computed(() => {
    return `${this.running().length} in parallel · ${this.needs().length} need you`;
  });

  protected readonly greeting = computed(() => {
    const h = this.now().getHours();
    const part = h < 5 ? 'evening' : h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening';
    const first = this.session.user()?.name?.split(/\s+/)[0];
    return first ? `Good ${part}, ${first}.` : `Good ${part}.`;
  });

  protected readonly summary = computed(() => {
    const now = this.now();
    const working = this.working().filter((i) => this.typeOf(i) === 'in_progress').length;
    const dueWeek = this.mine().filter((i) => {
      if (!i.dueDate) return false;
      return differenceInCalendarDays(parseISO(i.dueDate), now) <= 7;
    }).length;
    const needs = this.needs().length;
    const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    return [
      plural(working, 'task in progress', 'tasks in progress'),
      `${dueWeek} due this week`,
      plural(needs, 'thing needs you', 'things need you'),
    ].join(' · ');
  });

  protected prLabel(pr: Artifact): string {
    const repo = pr.repository && !pr.repository.includes('://') ? pr.repository : '';
    const id = pr.externalId ?? '';
    return repo
      ? `${repo}${id.startsWith('#') || id.startsWith('!') ? id : `#${id}`}`
      : id || pr.title;
  }

  protected dueLabel(i: Issue): string {
    if (!i.dueDate) return '—';
    const days = differenceInCalendarDays(parseISO(i.dueDate), this.now());
    if (days < 0) return 'Overdue';
    if (days === 0) return 'Today';
    if (days === 1) return 'Tomorrow';
    return format(parseISO(i.dueDate), 'MMM dd');
  }

  protected dueTone(i: Issue): string {
    if (!i.dueDate) return 'text-faint';
    return differenceInCalendarDays(parseISO(i.dueDate), this.now()) <= 0
      ? 'text-red'
      : 'text-muted-foreground';
  }

  protected projectSuffix(i: Issue): string {
    const p = i.projectId ? this.store.projectById().get(i.projectId) : undefined;
    return p ? ` · ${p.name}` : '';
  }

  protected ago(iso?: string): string {
    return iso ? relativeTime(iso) : '';
  }

  protected assigneeName(issue: Issue): string {
    if (!issue.assigneeId) return 'Unassigned';
    const agent = this.store.agentById().get(issue.assigneeId);
    if (agent) return `${agent.name} · Agent running`;
    return this.store.userById().get(issue.assigneeId)?.name ?? 'Unassigned';
  }
}
