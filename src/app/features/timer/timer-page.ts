import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import {
  LucideArrowLeft,
  LucideChevronLeft,
  LucideChevronRight,
  LucideCornerDownRight,
  LucideDynamicIcon,
  LucidePlus,
} from '@lucide/angular';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmInputImports } from '@spartan-ng/helm/input';
import { addDays, format, getISOWeek } from 'date-fns';
import { usePageShortcuts } from '../../core/keyboard';
import { TimeEntriesStore } from '../../core/stores/time-entries.store';
import { TramaStore } from '../../core/stores/trama.store';
import { TopBarActions } from '../../layout/page-chrome';
import { AppSelect, type Option } from '../../shared/app-select';
import { Kbd } from '../../shared/kbd';
import { PageHeader } from '../../shared/page-header';
import { Estimate } from '../../shared/estimate';
import { LogTimeDialogService } from './log-time-dialog';
import {
  HOUR,
  WEEK_START_DAY,
  buildGrid,
  clock,
  downloadText,
  entriesOnDay,
  hm,
  hoursMinutes,
  mondayOf,
  segments,
  suggestionCards,
  toCsv,
  weekDays,
  weekTitle,
  type DayEntry,
  type WeekDay,
} from './time-model';

type Composer = 'closed' | 'start';

/**
 * `/:workspace/timer` (v3 "23 · Time · Timesheet"): the week as a grid of tasks by day, with the timer on top and
 * the entries of one day beside it.
 *
 *   timer     what is running (or a start button), Switch task and Stop
 *   week      ‹ › through the weeks; the tracked total against the week before
 *   grid      one row per task worked on (subtasks under their parent), one column per day, day and week totals
 *   rail      the entries of the selected day (today by default)
 *
 * Time is your own; the API returns only the signed-in person's entries. Keyboard: T starts or stops, ⇧T switches
 * task, L logs a past session (the Log time dialog), E exports the week as CSV.
 */
@Component({
  selector: 'app-timer-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    RouterLink,
    LucideDynamicIcon,
    HlmButtonImports,
    HlmInputImports,
    PageHeader,
    Estimate,
    TopBarActions,
    Kbd,
    AppSelect,
  ],
  host: { class: 'flex h-full min-h-0 flex-col' },
  template: `
    <app-page-header class="hidden md:block" title="Time" />

    <ng-template appTopBarActions>
      <button hlmBtn variant="outline" type="button" (click)="exportWeek()">Export <app-kbd keys="e" /></button>
      <button hlmBtn type="button" (click)="logTime()">Log time <app-kbd keys="l" /></button>
    </ng-template>

    <main class="flex flex-col gap-5 px-4 pt-3 pb-8 md:hidden">
      @if (running(); as run) {
        <div class="flex items-center gap-2.5 border border-red/40 bg-red/10 px-3 py-2.5">
          <span class="size-2 shrink-0 bg-red" aria-hidden="true"></span>
          <button type="button" class="flex min-w-0 flex-1 flex-col text-left" (click)="timerDetail.set(true)">
            <span class="truncate text-[13px] leading-[17px] text-foreground">{{ runningTitle() }}</span>
            <span class="font-mono text-[10px] leading-[14px] text-faint">{{ runningMeta() }}</span>
          </button>
          <span class="shrink-0 font-mono text-[12px] tabular-nums text-foreground" role="timer">{{ elapsed() }}</span>
          <button
            type="button"
            class="grid size-9 shrink-0 place-items-center border border-red/50 text-red"
            aria-label="Stop timer"
            [disabled]="timers.busy()"
            (click)="timers.stop()"
          >
            <span class="size-2.5 bg-current" aria-hidden="true"></span>
          </button>
        </div>
      }

      <header class="flex items-end gap-3">
        <div class="min-w-0 flex-1">
          <p class="font-mono text-[10px] leading-4 text-faint uppercase">Me · Week {{ weekNumber() }}</p>
          <h1 class="font-title text-[24px] leading-7 text-foreground">My time</h1>
        </div>
        <button
          type="button"
          class="grid size-11 shrink-0 place-items-center border border-border text-foreground"
          aria-label="Log time"
          (click)="logTime()"
        >
          <svg [lucideIcon]="plusIcon" [size]="20" aria-hidden="true"></svg>
        </button>
      </header>

      @if (failure(); as message) {
        <p class="border border-red/40 bg-red/10 px-3 py-2 text-[13px] text-red" role="alert">{{ message }}</p>
      }

      <section class="flex flex-col gap-3" aria-label="This week">
        <div class="flex items-end gap-2">
          <span class="font-title text-[30px] leading-8 text-foreground">{{ totalText() }}</span>
          <span class="pb-0.5 font-mono text-[10px] text-faint uppercase">this week</span>
          <span class="flex-1"></span>
          <span class="font-mono text-[10px] text-faint">{{ lastWeekText() }} last week</span>
        </div>
        <div class="flex h-1 w-full bg-secondary" aria-hidden="true">
          <span class="block h-full bg-foreground" [style.width.%]="weekShare()"></span>
        </div>
        <div class="grid grid-cols-7 gap-1" role="group" aria-label="Choose a day">
          @for (d of days(); track d.from; let i = $index) {
            <button
              type="button"
              class="flex min-h-[50px] min-w-0 flex-col items-center justify-center gap-1 border px-0.5"
              [class]="railDay().from === d.from ? 'border-primary bg-primary/10 text-foreground' : 'border-border bg-card text-muted-foreground'"
              [attr.aria-pressed]="railDay().from === d.from"
              [attr.aria-label]="d.title"
              (click)="selected.set(d.from)"
            >
              <span class="font-mono text-[9px]">{{ d.label }}</span>
              <span class="font-mono text-[9px] tabular-nums">{{ hm(grid().dayTotals[i]) }}</span>
            </button>
          }
        </div>
      </section>

      @if (suggestions().length) {
        <section class="flex flex-col gap-2" aria-label="Suggested time">
          @for (s of suggestions(); track s.id) {
            <div class="bg-card flex flex-col gap-2 border border-l-2 border-delta-line px-3 py-3">
              <div class="flex items-center gap-2">
                <span class="font-mono text-[10px] text-delta">SUGGESTED{{ issueKey(s.issueId) ? ' · ' + issueKey(s.issueId) : '' }}</span>
                <span class="flex-1"></span>
                <span class="text-sm font-semibold text-foreground">{{ s.amount }}</span>
              </div>
              <p class="text-[13px] text-muted-foreground">{{ s.when }}</p>
              <div class="flex gap-2">
                <button hlmBtn type="button" class="h-9 flex-1" [disabled]="timers.busy()" (click)="timers.accept(s.id)">Add</button>
                <button hlmBtn variant="outline" type="button" class="h-9 flex-1" [disabled]="timers.busy()" (click)="timers.dismiss(s.id)">Dismiss</button>
              </div>
            </div>
          }
        </section>
      }

      <section class="flex flex-col" aria-label="Time tracked today">
        <div class="flex items-center gap-3 border-b border-border py-2">
          <h2 class="font-mono text-[10px] text-foreground uppercase">{{ railTitle() }}</h2>
          <span class="flex-1"></span>
          <span class="font-mono text-[11px] text-foreground">{{ railTotal() }}</span>
        </div>
        @for (e of railEntries(); track e.seg.id) {
          <div class="flex min-h-[52px] items-center gap-2.5 border-b border-border py-2">
            <span class="w-[82px] shrink-0 font-mono text-[10px] text-faint">{{ range(e) }}</span>
            <span class="h-7 w-[3px] shrink-0" [class]="e.seg.running ? 'bg-red' : 'bg-faint'" aria-hidden="true"></span>
            <span class="flex min-w-0 flex-1 flex-col">
              @if (issueKey(e.seg.issueId); as key) {
                <a class="truncate text-[13px] text-foreground" [routerLink]="['/', slug(), 'tasks', key]">{{ e.seg.description || key }}</a>
                <span class="font-mono text-[10px] text-faint">{{ key }}</span>
              } @else {
                <span class="truncate text-[13px] text-foreground">{{ e.seg.description || 'No task' }}</span>
              }
            </span>
            <span class="shrink-0 font-mono text-[11px] text-foreground">{{ hm(e.ms) }}</span>
          </div>
        } @empty {
          <p class="py-4 text-[13px] text-muted-foreground">No time on this day.</p>
        }
      </section>
    </main>

    <div class="hidden min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden md:flex">
      <div class="flex min-w-0 flex-1 flex-col gap-5 px-4 py-6 sm:px-8 lg:overflow-y-auto">
        @if (failure(); as message) {
          <p class="border-red/40 bg-red/10 text-red border px-4 py-2.5 text-[13px]" role="alert">{{ message }}</p>
        }

        <!-- timer -->
        <section class="bg-card border-border flex flex-wrap items-center gap-x-5 gap-y-3 border px-5 py-4" aria-label="Timer">
          @if (running(); as run) {
            <span class="bg-red size-2.5 shrink-0" aria-hidden="true"></span>
            <div class="flex flex-col gap-0.5">
              <span class="text-red font-mono text-[10px] leading-[13px]">RUNNING · SINCE {{ run.start | date: 'HH:mm' }}</span>
              <span class="text-foreground font-mono text-[30px] leading-[normal] tabular-nums" role="timer">{{ elapsed() }}</span>
            </div>
            <div class="flex min-w-0 flex-1 basis-60 flex-col gap-[3px]">
              <span class="text-faint truncate font-mono text-[10.5px] leading-[13px]">{{ runningMeta() }}</span>
              <span class="font-title text-foreground truncate text-[19px] leading-6">{{ runningTitle() }}</span>
            </div>
            <button hlmBtn variant="outline" type="button" [disabled]="timers.busy()" (click)="open('start')">
              Switch task <app-kbd keys="shift+t" />
            </button>
            <button hlmBtn type="button" [disabled]="timers.busy()" (click)="timers.stop()">Stop <app-kbd keys="t" /></button>
          } @else {
            <span class="border-faint size-2.5 shrink-0 border" aria-hidden="true"></span>
            <div class="flex flex-col gap-0.5">
              <span class="text-faint font-mono text-[10px] leading-[13px]">NOT TRACKING</span>
              <span class="text-muted-foreground font-mono text-[30px] leading-[normal] tabular-nums" role="timer">00:00:00</span>
            </div>
            <div class="flex min-w-0 flex-1 basis-60 flex-col gap-[3px]">
              <span class="text-faint truncate font-mono text-[10.5px] leading-[13px]">no timer running</span>
              <span class="font-title text-muted-foreground truncate text-[19px] leading-6">Pick a task, then start the timer</span>
            </div>
            <button hlmBtn type="button" [disabled]="timers.busy()" (click)="startOrOpen()">Start timer <app-kbd keys="t" /></button>
          }
        </section>

        <!-- composer -->
        @if (composer() !== 'closed') {
          <form
            class="bg-card border-border grid gap-3 border p-4 sm:grid-cols-2"
            aria-label="Start a timer"
            (submit)="submit($event)"
            (keydown.escape)="composer.set('closed')"
          >
            <div class="flex items-center gap-3 sm:col-span-2">
              <span class="text-foreground font-mono text-[10px] leading-[13px]">
                {{ running() ? 'SWITCH TASK' : 'START A TIMER' }}
              </span>
              <span class="flex-1"></span>
              <app-kbd keys="esc" />
            </div>
            <div class="grid gap-1.5 sm:col-span-2">
              <label for="timer-description" class="text-faint font-mono text-[10.5px] uppercase">Description</label>
              <input
                id="timer-description"
                hlmInput
                class="w-full"
                placeholder="What are you working on?"
                [value]="description()"
                (input)="description.set($any($event.target).value)"
              />
            </div>
            <div class="grid min-w-0 gap-1.5">
              <label for="timer-project" class="text-faint font-mono text-[10.5px] uppercase">Project</label>
              <app-select controlId="timer-project" [options]="projectChoices()" [value]="projectId()" (valueChange)="selectProject($event)" />
            </div>
            <div class="grid min-w-0 gap-1.5">
              <label for="timer-issue" class="text-faint font-mono text-[10.5px] uppercase">Task</label>
              <app-select controlId="timer-issue" [options]="issueChoices()" [(value)]="issueId" />
            </div>
            <div class="flex items-center gap-2 sm:col-span-2">
              <button hlmBtn type="submit" [disabled]="timers.busy()">
                {{ running() ? 'Switch' : 'Start timer' }} <app-kbd keys="enter" />
              </button>
              <button hlmBtn variant="outline" type="button" (click)="composer.set('closed')">Cancel</button>
            </div>
          </form>
        }

        <!-- time suggested from a thread's active time (v3 mobile "10 My time"): it counts once you add it -->
        @if (suggestions().length) {
          <div class="flex flex-col gap-3 md:hidden">
            @for (s of suggestions(); track s.id) {
              <div class="bg-card border-delta-line flex flex-col gap-2 border border-l-2 px-3.5 py-3" role="group" aria-label="Suggested time">
                <div class="flex items-center gap-2">
                  <span class="text-delta font-mono text-[10px] leading-[13px]">SUGGESTED{{ issueKey(s.issueId) ? ' · ' + issueKey(s.issueId) : '' }}</span>
                  <span class="flex-1"></span>
                  <span class="text-foreground text-[14px] leading-[18px] font-semibold">{{ s.amount }}</span>
                </div>
                <p class="text-text-2 text-[13px] leading-[18px]">{{ s.when }}</p>
                <div class="flex gap-2">
                  <button hlmBtn type="button" class="h-9 flex-1" [disabled]="timers.busy()" (click)="timers.accept(s.id)">Add</button>
                  <button hlmBtn variant="outline" type="button" class="h-9 flex-1" [disabled]="timers.busy()" (click)="timers.dismiss(s.id)">Dismiss</button>
                </div>
              </div>
            }
          </div>
        }

        <!-- week -->
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div class="outline-border flex outline-1 -outline-offset-1">
            <button
              type="button"
              class="text-muted-foreground hover:text-foreground flex h-[26px] w-7 items-center justify-center"
              aria-label="Previous week"
              (click)="shift(-1)"
            >
              <svg [lucideIcon]="prevIcon" [size]="14"></svg>
            </button>
            <button
              type="button"
              class="border-border text-muted-foreground hover:text-foreground flex h-[26px] w-7 items-center justify-center border-l"
              aria-label="Next week"
              (click)="shift(1)"
            >
              <svg [lucideIcon]="nextIcon" [size]="14"></svg>
            </button>
          </div>
          <h2 class="font-title text-foreground text-[19px] leading-6">{{ title() }}</h2>
          <span class="flex-1"></span>
          <div class="flex items-center gap-2">
            <span class="text-foreground text-[14px] leading-[18px] font-semibold">{{ totalText() }}</span>
            <span class="text-faint font-mono text-[10.5px]">{{ lastWeekText() }} the week before</span>
            <span class="bg-secondary h-1 w-[120px]" aria-hidden="true">
              <span class="bg-foreground block h-1" [style.width.%]="weekShare()"></span>
            </span>
          </div>
        </div>

        <!-- grid -->
        <div class="border-border hidden overflow-x-auto border md:block">
          <div class="min-w-[640px]" role="table" aria-label="Time tracked this week, by task and day">
            <div class="bg-card border-border grid h-[34px] border-b" [class]="cols" role="row">
              <span class="text-faint flex items-center px-3.5 font-mono text-[10px]" role="columnheader">TASK</span>
              @for (d of days(); track d.from) {
                <button
                  type="button"
                  class="border-border flex items-center justify-center border-l font-mono text-[9.5px]"
                  [class]="d.today ? 'text-red bg-red/8' : d.weekend ? 'text-faint' : 'text-muted-foreground'"
                  [class.underline]="railDay().from === d.from && !d.today"
                  [class.underline-offset-4]="railDay().from === d.from && !d.today"
                  role="columnheader"
                  [attr.aria-pressed]="railDay().from === d.from"
                  (click)="selected.set(d.from)"
                >
                  {{ d.label }}
                </button>
              }
              <span class="text-foreground border-border flex items-center justify-center border-l font-mono text-[9.5px]" role="columnheader">TOTAL</span>
            </div>

            @for (row of grid().rows; track row.id) {
              <div class="border-border grid h-[42px] border-b" [class]="cols" role="row">
                <div class="flex min-w-0 items-center gap-2 pe-3.5" [class]="row.depth ? 'ps-8' : 'ps-3.5'" role="cell">
                  @if (row.depth) {
                    <svg [lucideIcon]="subIcon" [size]="12" class="text-faint -ms-5 shrink-0"></svg>
                  }
                  @if (row.issue; as issue) {
                    <span class="text-faint shrink-0 font-mono text-[10.5px]" [class]="row.depth ? 'w-[66px]' : 'w-[58px]'">{{ issue.key }}</span>
                    <a
                      class="text-foreground min-w-0 truncate text-[12.5px] hover:underline hover:underline-offset-4"
                      [routerLink]="['/', slug(), 'tasks', issue.key]"
                      >{{ issue.title }}</a
                    >
                    <span class="flex-1"></span>
                    @if (issue.threadUrl) {
                      <span class="bg-delta-line size-1.5 shrink-0" title="Delta thread linked" aria-hidden="true"></span>
                    }
                  } @else {
                    <span class="text-faint w-[58px] shrink-0 font-mono text-[10.5px]">—</span>
                    <span class="text-muted-foreground min-w-0 truncate text-[12.5px]">Other · no task</span>
                  }
                </div>
                @for (d of days(); track d.from; let i = $index) {
                  <div
                    class="border-border flex items-center justify-center gap-1 border-l font-mono"
                    [class]="d.today ? 'bg-red/4' : ''"
                    role="cell"
                  >
                    @if (row.cells[i]) {
                      <span class="text-foreground text-[11.5px]">{{ hm(row.cells[i]) }}</span>
                      @if (row.running && d.today) {
                        <span class="bg-red size-[5px]" title="Timer running" aria-hidden="true"></span>
                      }
                    } @else if (!d.future) {
                      <span class="text-line text-[11px]" aria-label="none">—</span>
                    }
                  </div>
                }
                <div class="border-border text-foreground flex items-center justify-center border-l font-mono text-[11.5px]" role="cell">
                  {{ hm(row.total) }}
                </div>
              </div>
            } @empty {
              <div class="border-border text-muted-foreground border-b px-3.5 py-6 text-center text-[13px]" role="row">
                @if (timers.state() === 'loading') {
                  Loading time entries…
                } @else {
                  Nothing tracked this week. Start the timer or log a past session.
                }
              </div>
            }

            <button
              type="button"
              class="text-faint hover:text-muted-foreground border-border flex h-[38px] w-full items-center gap-2 border-b px-3.5 text-[12.5px]"
              (click)="logTime()"
            >
              <svg [lucideIcon]="plusIcon" [size]="12"></svg> Add a task to this week
            </button>

            <div class="bg-card grid h-[38px]" [class]="cols" role="row">
              <span class="text-foreground flex items-center px-3.5 font-mono text-[10px]" role="rowheader">DAY TOTAL</span>
              @for (d of days(); track d.from; let i = $index) {
                <span class="border-border text-foreground flex items-center justify-center border-l font-mono text-[11.5px] font-semibold" role="cell">
                  {{ grid().dayTotals[i] ? hm(grid().dayTotals[i]) : '' }}
                </span>
              }
              <span class="border-border text-foreground flex items-center justify-center border-l font-mono text-[12px] font-semibold" role="cell">
                {{ hm(grid().total) }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- Compact day-based view for phones; the task-by-day matrix remains on larger screens. -->
      <section class="bg-card border-border mx-4 mb-4 border md:hidden" aria-label="Time tracked by day">
        <div class="border-border flex items-center justify-between border-b px-3 py-2">
          <h2 class="text-foreground text-[13px]">{{ railTitle() }}</h2>
          <span class="text-muted-foreground font-mono text-[11px]">{{ railTotal() }}</span>
        </div>
        @for (e of railEntries(); track e.seg.id) {
          <div class="border-border flex min-h-11 items-center gap-2 border-b px-3 py-2">
            <span class="text-faint w-[92px] shrink-0 font-mono text-[10px]">{{ range(e) }}</span>
            <span class="min-w-0 flex-1 truncate text-[12px]">{{ e.seg.description || 'No task' }}</span>
            <span class="text-foreground shrink-0 font-mono text-[11px]">{{ hm(e.ms) }}</span>
          </div>
        } @empty {
          <p class="text-muted-foreground px-3 py-4 text-[13px]">No time on this day.</p>
        }
        <div class="grid grid-cols-7 gap-1 p-2" aria-label="Choose a day">
          @for (d of days(); track d.from; let i = $index) {
            <button type="button" class="border-border flex min-h-11 min-w-0 flex-col items-center justify-center border px-0.5"
              [class]="railDay().from === d.from ? 'border-primary bg-primary/10 text-foreground' : 'text-muted-foreground'"
              [attr.aria-pressed]="railDay().from === d.from" [attr.aria-label]="d.title"
              (click)="selected.set(d.from)">
              <span class="font-mono text-[9px]">{{ d.label }}</span>
              <span class="font-mono text-[9px]">{{ hm(grid().dayTotals[i]) }}</span>
            </button>
          }
        </div>
      </section>

      <!-- the entries of one day -->
      <aside
        class="bg-card border-border hidden w-full shrink-0 border-t px-5 py-[18px] lg:block lg:w-[340px] lg:overflow-y-auto lg:border-t-0 lg:border-l"
        aria-label="Entries of the day"
      >
        <div class="flex items-center pb-2.5 font-mono">
          <h2 class="text-foreground text-[10px] leading-[13px]">{{ railTitle() }}</h2>
          <span class="flex-1"></span>
          <span class="text-foreground text-[10.5px]">{{ railTotal() }}</span>
        </div>
        @for (e of railEntries(); track e.seg.id) {
          <div class="border-border flex min-h-[34px] items-center gap-2.5 border-t py-2">
            <span class="text-faint w-[92px] shrink-0 font-mono text-[10.5px]">{{ range(e) }}</span>
            <span class="h-[18px] w-[3px] shrink-0" [class]="e.seg.running ? 'bg-red' : 'bg-faint'" aria-hidden="true"></span>
            @if (issueKey(e.seg.issueId); as key) {
              <a
                class="text-foreground min-w-0 truncate text-[12.5px] hover:underline hover:underline-offset-4"
                [routerLink]="['/', slug(), 'tasks', key]"
                [title]="e.seg.description"
                >{{ key }}</a
              >
            } @else {
              <span class="text-foreground min-w-0 truncate text-[12.5px]">{{ e.seg.description || 'No task' }}</span>
            }
            <span class="flex-1"></span>
            @if (e.seg.running) {
              <span class="text-red font-mono text-[9.5px]">running</span>
            }
            <span class="text-foreground w-9 shrink-0 text-end font-mono text-[11px]">{{ hm(e.ms) }}</span>
          </div>
        } @empty {
          <p class="border-border text-muted-foreground border-t pt-3 text-[13px]">
            @if (timers.state() === 'loading') {
              Loading…
            } @else {
              No time on this day.
            }
          </p>
        }
      </aside>
    </div>
    @if (timerDetail() && running(); as run) {
      <section
        class="bg-background fixed inset-0 z-[70] flex flex-col md:hidden"
        aria-label="Running timer details"
      >
        <header class="border-border flex min-h-14 shrink-0 items-center gap-3 border-b px-[18px] pt-[env(safe-area-inset-top)]">
          <button
            type="button"
            class="grid size-11 shrink-0 place-items-center text-foreground"
            aria-label="Back to My time"
            (click)="timerDetail.set(false)"
          >
            <svg [lucideIcon]="backIcon" [size]="20" aria-hidden="true"></svg>
          </button>
          <div class="flex min-w-0 flex-1 flex-col gap-px">
            <span class="text-faint truncate font-mono text-[10px] leading-[13px] uppercase">
              {{ issueKey(run.entry.issueId) || 'NO TASK' }} · TIMER
            </span>
          </div>
          <button
            type="button"
            class="grid size-11 shrink-0 place-items-center text-foreground"
            aria-label="Close timer details"
            (click)="timerDetail.set(false)"
          >
            <span class="size-2 bg-current" aria-hidden="true"></span>
          </button>
        </header>

        <main class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <section class="flex flex-col items-center gap-2.5 px-6 pt-8 pb-6 text-center">
            <span class="flex items-center gap-2 font-mono text-[10px] text-red uppercase">
              <span class="size-2 bg-red" aria-hidden="true"></span>
              Running · since {{ run.start | date: 'HH:mm' }}
            </span>
            <span class="font-mono text-[56px] leading-none tabular-nums text-foreground" role="timer">{{ elapsed() }}</span>
            @if (run.entry.issueId; as id) {
              <a
                class="font-title text-foreground text-[21px] leading-[26px]"
                [routerLink]="['/', slug(), 'tasks', issueKey(id)]"
                (click)="timerDetail.set(false)"
              >
                {{ runningTitle() }}
              </a>
            } @else {
              <span class="font-title text-foreground text-[21px] leading-[26px]">{{ runningTitle() }}</span>
            }
            <span class="font-mono text-[10px] text-faint">{{ runningMeta() }}</span>
            <span class="font-mono text-[10px] text-faint">{{ todayTaskTotal() }} today on this task</span>
          </section>

          @if (runningIssue(); as issue) {
            <section class="flex flex-col gap-2.5 border-y border-border px-6 py-4" aria-label="Task total">
              <div class="flex items-center gap-2">
                <span class="font-mono text-[10px] text-foreground uppercase">Task total</span>
                <span class="flex-1"></span>
                <span class="font-mono text-[10px] text-faint">{{ todayTaskTotal() }} today ·</span>
                @if (issue.estimate !== undefined && issue.estimate !== null) {
                  <app-estimate [value]="issue.estimate" [size]="11" />
                }
              </div>
            </section>
          }

          <section class="flex flex-col px-6 py-4" aria-label="Today's timer entries">
            <h2 class="font-mono text-[10px] text-foreground uppercase">Today</h2>
            @for (entry of currentTaskEntries(); track entry.seg.id) {
              <div class="flex min-h-10 items-center gap-2.5 border-b border-border">
                <span class="font-mono text-[10px] text-muted-foreground">
                  {{ range(entry) }}
                </span>
                <span class="flex-1"></span>
                @if (entry.seg.running) {
                  <span class="font-mono text-[9px] text-red uppercase">running</span>
                }
                <span class="font-mono text-[11px] text-foreground">{{ hm(entry.ms) }}</span>
              </div>
            } @empty {
              <p class="py-3 text-[12px] text-muted-foreground">No time logged for this task today yet.</p>
            }
          </section>
        </main>

        <footer class="border-border bg-card flex shrink-0 gap-2 border-t px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
          <button
            hlmBtn
            variant="outline"
            type="button"
            class="min-h-11 flex-1"
            [disabled]="timers.busy()"
            (click)="timerDetail.set(false); open('start')"
          >
            Switch task
          </button>
          <button
            hlmBtn
            variant="destructive"
            type="button"
            class="min-h-11 flex-1"
            [disabled]="timers.busy()"
            (click)="timerDetail.set(false); timers.stop()"
          >
            Stop
          </button>
        </footer>
      </section>
    }
  `,
})
export class TimerPage {
  protected readonly store = inject(TramaStore);
  protected readonly timers = inject(TimeEntriesStore);
  private readonly logDialog = inject(LogTimeDialogService);

  protected readonly cols = 'grid-cols-[minmax(240px,1fr)_repeat(7,54px)_76px]';
  protected readonly backIcon = LucideArrowLeft;
  protected readonly prevIcon = LucideChevronLeft;
  protected readonly nextIcon = LucideChevronRight;
  protected readonly subIcon = LucideCornerDownRight;
  protected readonly plusIcon = LucidePlus;
  protected readonly hm = hm;

  protected readonly slug = computed(() => this.store.slug() ?? '');
  protected readonly composer = signal<Composer>('closed');
  protected readonly failure = computed(() => this.timers.error());
  protected readonly description = signal('');
  protected readonly projectId = signal('');
  protected readonly issueId = signal('');
  protected readonly timerDetail = signal(false);
  /** Weeks away from the current one (0 = this week, -1 = last week). */
  protected readonly offset = signal(0);
  /** Start of the day whose entries the rail lists; null follows today (or the week's first day). */
  protected readonly selected = signal<number | null>(null);
  protected readonly now = signal(Date.now());

  protected readonly running = computed(() => {
    const entry = this.timers.running();
    if (!entry) return null;
    return { entry, start: Date.parse(entry.startedAt) };
  });
  /** Whole days only change at midnight, so the grid is not rebuilt every second unless a timer runs. */
  private readonly dayStamp = computed(() => {
    const d = new Date(this.now());
    d.setHours(12, 0, 0, 0);
    return d.getTime();
  });
  private readonly startsOn = computed(() => WEEK_START_DAY[this.store.settings().weekStart] ?? 1);
  private readonly monday = computed(
    () => addDays(mondayOf(this.dayStamp(), this.startsOn()), 7 * this.offset()).getTime(),
  );
  protected readonly days = computed<WeekDay[]>(() => weekDays(this.monday(), this.dayStamp()));
  private readonly segs = computed(() =>
    segments(this.timers.entries(), this.running() ? this.now() : this.dayStamp()),
  );
  private readonly issuesById = computed(() => new Map(this.store.issues().map((i) => [i.id, i])));
  /** Time `trama sync` suggested; shown on phones only, as in the mobile "My time" frame. */
  protected readonly suggestions = computed(() => suggestionCards(this.timers.suggestions()));
  protected readonly grid = computed(() => buildGrid(this.segs(), this.days(), this.issuesById()));
  private readonly lastWeekTotal = computed(() => {
    const prev = weekDays(addDays(this.monday(), -7).getTime(), this.dayStamp());
    return buildGrid(this.segs(), prev, this.issuesById()).total;
  });
  protected readonly title = computed(() => weekTitle(this.monday()));
  protected readonly weekNumber = computed(() => getISOWeek(new Date(this.monday())));
  protected readonly totalText = computed(() => hoursMinutes(this.grid().total));
  protected readonly lastWeekText = computed(() => hoursMinutes(this.lastWeekTotal()));
  protected readonly weekShare = computed(() => {
    const last = this.lastWeekTotal();
    return last ? Math.min(100, (this.grid().total / last) * 100) : this.grid().total ? 100 : 0;
  });

  protected readonly railDay = computed<WeekDay>(() => {
    const days = this.days();
    const picked = this.selected();
    return days.find((d) => d.from === picked) ?? days.find((d) => d.today) ?? days[0];
  });
  protected readonly railEntries = computed(() => entriesOnDay(this.segs(), this.railDay()));
  private readonly currentDay = computed(() =>
    weekDays(mondayOf(this.dayStamp(), this.startsOn()), this.dayStamp()).find((day) => day.today),
  );
  protected readonly currentTaskEntries = computed(() => {
    const issueId = this.running()?.entry.issueId;
    const day = this.currentDay();
    return issueId && day
      ? entriesOnDay(this.segs(), day).filter((entry) => entry.seg.issueId === issueId)
      : [];
  });
  protected readonly todayTaskTotal = computed(() =>
    hoursMinutes(this.currentTaskEntries().reduce((total, entry) => total + entry.ms, 0)),
  );
  protected readonly runningIssue = computed(() => {
    const id = this.running()?.entry.issueId;
    return id ? this.store.getIssue(id) : undefined;
  });
  protected readonly railTitle = computed(() => {
    const d = this.railDay();
    return `${d.today ? 'TODAY · ' : ''}${d.label}`;
  });
  protected readonly railTotal = computed(() => hm(this.railEntries().reduce((n, e) => n + e.ms, 0)));

  protected readonly elapsed = computed(() => {
    const run = this.running();
    return run ? clock(this.now() - run.start) : '00:00:00';
  });
  protected readonly runningTitle = computed(() => {
    const entry = this.running()?.entry;
    if (!entry) return '';
    const issue = entry.issueId ? this.issuesById().get(entry.issueId) : undefined;
    return issue?.title ?? (entry.description || 'Tracking time');
  });
  protected readonly runningMeta = computed(() => {
    const entry = this.running()?.entry;
    if (!entry) return '';
    const issue = entry.issueId ? this.issuesById().get(entry.issueId) : undefined;
    const project = this.store.projects().find((p) => p.id === (entry.projectId ?? issue?.projectId));
    return [issue?.key ?? 'No task', project?.name].filter(Boolean).join(' · ');
  });

  protected readonly projectChoices = computed<Option[]>(() => [
    { value: '', label: 'No project' },
    ...this.store.projects().map((project) => ({ value: project.id, label: project.name })),
  ]);
  protected readonly issueChoices = computed<Option[]>(() => {
    const projectId = this.projectId();
    return [
      { value: '', label: 'No task' },
      ...this.store
        .issues()
        .filter((issue) => !projectId || issue.projectId === projectId)
        .map((issue) => ({ value: issue.id, label: issue.title, hint: issue.key })),
    ];
  });

  constructor() {
    const tick = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(tick));
    effect(() => {
      if (!this.slug() || !this.store.ready()) return;
      untracked(() => {
        void this.timers.load();
        void this.timers.loadSuggestions();
      });
    });
    usePageShortcuts([
      { keys: 't', label: 'Start or stop the timer', run: () => this.toggle() },
      { keys: 'shift+t', label: 'Switch task', run: () => this.open('start') },
      { keys: 'l', label: 'Log time', run: () => this.logTime() },
      { keys: 'e', label: 'Export the week as CSV', run: () => this.exportWeek() },
    ]);
  }

  protected shift(by: number): void {
    this.offset.update((n) => n + by);
    this.selected.set(null);
  }

  protected issueKey(id: string | null): string {
    return (id && this.issuesById().get(id)?.key) || '';
  }

  protected range(e: DayEntry): string {
    return `${format(e.from, 'HH:mm')}–${e.seg.running ? 'now' : format(e.to, 'HH:mm')}`;
  }

  protected selectProject(id: string): void {
    this.projectId.set(id);
    if (!this.issueChoices().some((issue) => issue.value === this.issueId())) this.issueId.set('');
  }

  protected open(mode: Exclude<Composer, 'closed'>): void {
    this.composer.set(mode);
  }

  /** The Log time dialog, on the day the rail shows. */
  protected logTime(): void {
    const day = this.railDay();
    this.logDialog.open({
      date: day.future ? new Date() : new Date(day.from),
      onLogged: () => void this.timers.load({ force: true }),
    });
  }

  /** T: stop what runs, or start (asking for the task first when the form is closed). */
  protected toggle(): void {
    if (this.running()) void this.timers.stop();
    else this.startOrOpen();
  }

  protected startOrOpen(): void {
    if (this.composer() === 'start') void this.start();
    else this.open('start');
  }

  private target() {
    return {
      description: this.description().trim(),
      projectId: this.projectId() || null,
      issueId: this.issueId() || null,
    };
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    await this.start();
  }

  private async start(): Promise<void> {
    if (await this.timers.start(this.target())) {
      this.description.set('');
      this.composer.set('closed');
      this.offset.set(0);
      this.selected.set(null);
    }
  }

  /** The week's entries as a CSV file: one line per entry (a running timer counts up to now). */
  protected exportWeek(): void {
    const days = this.days();
    const from = days[0].from;
    const to = days[days.length - 1].to;
    const rows: (string | number)[][] = [['Date', 'Start', 'End', 'Hours', 'Task', 'Title', 'Project', 'Description']];
    for (const seg of this.segs().filter((s) => s.end > from && s.start < to).sort((a, b) => a.start - b.start)) {
      const issue = seg.issueId ? this.issuesById().get(seg.issueId) : undefined;
      const project = this.store.projects().find((p) => p.id === (seg.projectId ?? issue?.projectId));
      rows.push([
        format(seg.start, 'yyyy-MM-dd'),
        format(seg.start, 'HH:mm'),
        seg.running ? '' : format(seg.end, 'HH:mm'),
        Number(((seg.end - seg.start) / HOUR).toFixed(2)),
        issue?.key ?? '',
        issue?.title ?? '',
        project?.name ?? '',
        seg.description,
      ]);
    }
    downloadText(`time-${format(from, 'yyyy-MM-dd')}.csv`, toCsv(rows));
  }
}
