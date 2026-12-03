// Display options of the task table (the toolbar's "Display" popover): the layout (list, board, timeline),
// then what that layout offers: grouping (columns on a board) and ordering, the list toggles and which
// properties rows show, or whether the timeline keeps finished projects (its zoom and grouping are in its toolbar).
import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import {
  LucideArrowDownWideNarrow,
  LucideArrowUpNarrowWide,
  LucideChartGantt,
  LucideDynamicIcon,
  LucideKanban,
  LucideList,
} from '@lucide/angular';
import { DisplayMenuImports, type DisplayOption } from '../../shared/display-menu';
import {
  DEFAULT_DISPLAY,
  GROUPS,
  GROUP_LABEL,
  PROPS,
  PROP_LABEL,
  SORTS,
  SORT_LABEL,
  type IssueDisplay,
  type IssueGroup,
  type IssueLayout,
  type IssueProp,
  type IssueSort,
} from './issue-model';

/** What a board can use as its columns. */
export const BOARD_GROUPS: readonly IssueGroup[] = [
  'status',
  'priority',
  'assigneeId',
  'kind',
  'projectId',
];

const LAYOUT_META = {
  list: { label: 'List', icon: LucideList },
  board: { label: 'Board', icon: LucideKanban },
  timeline: { label: 'Timeline', icon: LucideChartGantt },
} as const;

/** Are the options in the Display menu the defaults (the layout aside)? */
export function isDefaultDisplay(
  d: IssueDisplay,
  defaults: IssueDisplay = DEFAULT_DISPLAY,
): boolean {
  if (d.layout === 'timeline') return d.showCompleted === defaults.showCompleted;
  return (
    d.groupBy === defaults.groupBy &&
    d.sortField === defaults.sortField &&
    d.sortDir === defaults.sortDir &&
    d.showEmptyGroups === defaults.showEmptyGroups &&
    d.density === defaults.density &&
    d.nested === defaults.nested &&
    [...d.hidden].sort().join() === [...defaults.hidden].sort().join()
  );
}

@Component({
  selector: 'app-issue-display',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisplayMenuImports, LucideDynamicIcon, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    @let d = display();
    @if (inline()) {
      <ng-container *ngTemplateOutlet="body" />
    } @else {
      <app-display-button [changed]="changed()">
        <ng-container *ngTemplateOutlet="body" />
      </app-display-button>
    }

    <ng-template #body>
      @if (layouts().length > 1) {
        <div
          class="grid gap-1.5 px-3.5 pt-1 pb-2"
          [style.grid-template-columns]="'repeat(' + layouts().length + ', 1fr)'"
          role="group"
          aria-label="Layout"
        >
          @for (l of layouts(); track l) {
            <button
              type="button"
              class="flex h-14 flex-col items-center justify-center gap-1 border text-[12px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
              [class]="
                d.layout === l
                  ? 'border-border-strong bg-hover text-foreground'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-hover'
              "
              [attr.aria-pressed]="d.layout === l"
              (click)="patch.emit({ layout: l })"
            >
              <svg [lucideIcon]="layoutMeta[l].icon" [size]="16"></svg>
              {{ layoutMeta[l].label }}
            </button>
          }
        </div>
      }

      @if (d.layout === 'timeline') {
        <!-- Zoom and grouping sit in the timeline's own toolbar (App · 11). -->
        <app-display-section [label]="layouts().length > 1 ? 'Timeline options' : ''">
          <app-display-toggle
            label="Show completed projects"
            [checked]="d.showCompleted"
            (checkedChange)="patch.emit({ showCompleted: $event })"
          />
        </app-display-section>
      } @else {
        @if (!groupLocked()) {
          <app-display-row [label]="board() ? 'Columns' : 'Grouping'">
            <app-display-select
              label="Grouping"
              [options]="groupOptions()"
              [value]="d.groupBy"
              (valueChange)="patch.emit({ groupBy: $any($event) })"
            />
          </app-display-row>
        }
        @if (!sortLocked()) {
          <app-display-row label="Ordering">
            <div class="flex items-center gap-1">
              <app-display-select
                label="Ordering"
                [options]="sortOptions"
                [value]="d.sortField"
                (valueChange)="patch.emit({ sortField: $any($event) })"
              />
              <button
                type="button"
                class="border-border text-muted-foreground hover:text-foreground hover:bg-hover flex size-7 items-center justify-center border outline-none focus-visible:ring-1 focus-visible:ring-ring"
                [attr.aria-label]="
                  d.sortDir === 'asc'
                    ? 'Ascending, switch to descending'
                    : 'Descending, switch to ascending'
                "
                [title]="d.sortDir === 'asc' ? 'Ascending' : 'Descending'"
                (click)="patch.emit({ sortDir: d.sortDir === 'asc' ? 'desc' : 'asc' })"
              >
                <svg [lucideIcon]="d.sortDir === 'asc' ? ascIcon : descIcon" [size]="14"></svg>
              </button>
            </div>
          </app-display-row>
        }

        @if (!board()) {
          <app-display-section label="List options">
            <app-display-toggle
              label="Nest sub-tasks under their parent"
              [checked]="d.nested"
              (checkedChange)="patch.emit({ nested: $event })"
            />
            <app-display-toggle
              label="Show empty groups"
              [checked]="d.showEmptyGroups"
              (checkedChange)="patch.emit({ showEmptyGroups: $event })"
            />
            <app-display-toggle
              label="Compact rows"
              [checked]="d.density === 'compact'"
              (checkedChange)="patch.emit({ density: $event ? 'compact' : 'comfortable' })"
            />
          </app-display-section>
        }

        <app-display-section label="Display properties">
          <div class="flex flex-wrap gap-1.5 px-3.5 pb-1">
            @for (p of props(); track p) {
              <button
                type="button"
                class="h-6 border px-2 text-[12px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
                [class]="
                  d.hidden.includes(p)
                    ? 'border-border text-faint hover:text-muted-foreground'
                    : 'border-border-strong bg-hover text-foreground'
                "
                [attr.aria-pressed]="!d.hidden.includes(p)"
                (click)="toggleProp(p)"
              >
                {{ propLabel[p] }}
              </button>
            }
          </div>
        </app-display-section>
      }

      @if (changed()) {
        <div class="border-border mt-2 flex justify-end border-t px-3.5 pt-2">
          <button
            type="button"
            class="text-muted-foreground hover:text-foreground text-[12px] outline-none focus-visible:underline"
            (click)="reset.emit()"
          >
            Reset to default
          </button>
        </div>
      }
    </ng-template>
  `,
})
export class IssueDisplayMenu {
  readonly display = input.required<IssueDisplay>();
  /** Layouts the page offers (the switch shows when there are two or more). */
  readonly layouts = input<readonly IssueLayout[]>([]);
  /** Grouping / ordering fixed by the page: their rows are left out. */
  readonly groupLocked = input(false);
  readonly sortLocked = input(false);
  /** Properties the page never shows: not offered. */
  readonly hideProps = input<readonly IssueProp[]>([]);
  readonly defaults = input<IssueDisplay>(DEFAULT_DISPLAY);
  /** Render the options without a trigger when embedded in a dialog sheet. */
  readonly inline = input(false);

  readonly patch = output<Partial<IssueDisplay>>();
  readonly reset = output<void>();

  protected readonly board = computed(() => this.display().layout === 'board');
  protected readonly groupOptions = computed<DisplayOption[]>(() =>
    (this.board() ? BOARD_GROUPS : GROUPS).map((g) => ({ value: g, label: GROUP_LABEL[g] })),
  );
  protected readonly props = computed(() => {
    const skip = new Set<IssueProp>(this.hideProps());
    // Cards show the assignee only; the other columns are list-only.
    return PROPS.filter((p) => !skip.has(p) && (!this.board() || p === 'assignee'));
  });
  protected readonly changed = computed(() => !isDefaultDisplay(this.display(), this.defaults()));

  protected readonly sortOptions: readonly DisplayOption[] = SORTS.map((s: IssueSort) => ({
    value: s,
    label: SORT_LABEL[s],
  }));
  protected readonly propLabel = PROP_LABEL;
  protected readonly layoutMeta = LAYOUT_META;
  protected readonly ascIcon = LucideArrowUpNarrowWide;
  protected readonly descIcon = LucideArrowDownWideNarrow;

  protected toggleProp(p: IssueProp): void {
    const hidden = this.display().hidden;
    this.patch.emit({
      hidden: hidden.includes(p) ? hidden.filter((x) => x !== p) : [...hidden, p],
    });
  }
}
