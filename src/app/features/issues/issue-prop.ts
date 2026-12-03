// Inline property editors: a glyph button that opens a searchable popover (rows, cards, detail),
// and the centered command dialog opened by s / p / a / w / bulk actions.
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  booleanAttribute,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { LucideChevronDown, LucideCircleUserRound, LucideDynamicIcon } from '@lucide/angular';
import { HlmCommandImports } from '@spartan-ng/helm/command';
import { HlmPopoverImports } from '@spartan-ng/helm/popover';
import { HlmTooltip } from '@spartan-ng/helm/tooltip';
import {
  ISSUE_STATUS_META,
  TramaStore,
  PRIORITY_META,
  formatEstimateLong,
  resolveStatusEntry,
  Viewport,
  type Issue,
} from '../../core';
import { ActorAvatar } from '../../shared/actor-avatar';
import { Estimate, EstimateGlyph } from '../../shared/estimate';
import { PriorityIcon } from '../../shared/priority-icon';
import { StatusIcon } from '../../shared/status';
import { V3Est, V3Priority, V3Status } from '../../shared/v3';
import { MobileBottomSheet } from '../../shared/mobile-bottom-sheet';
import { EstimateDialog } from './estimate-dialog';
import { IssueActions } from './issue-actions';
import { PROMPT_TITLE } from './issue-options';
import { IssueOptionList } from './issue-option-list';

type PropField = 'status' | 'priority' | 'assignee' | 'estimate';
const KEY: Record<PropField, string> = { status: 'S', priority: 'P', assignee: 'A', estimate: 'E' };

/** `<app-issue-prop [issue]="i" field="status" />` — click the glyph to change it in place. */
@Component({
  selector: 'app-issue-prop',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    HlmPopoverImports,
    NgTemplateOutlet,
    MobileBottomSheet,
    HlmTooltip,
    IssueOptionList,
    StatusIcon,
    PriorityIcon,
    ActorAvatar,
    LucideDynamicIcon,
    Estimate,
    EstimateGlyph,
    V3Est,
    V3Priority,
    V3Status,
  ],
  host: { class: 'inline-flex shrink-0' },
  template: `
    @let i = issue();
    @if (vp.isMobile()) {
      <button
        type="button"
        class="focus-visible:ring-ring inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md outline-none focus-visible:ring-2 disabled:pointer-events-none"
        [class]="
          chip() ? 'text-[12.5px]' : 'hover:bg-accent ' + (showLabel() ? 'px-2 text-[13px]' : '')
        "
        [disabled]="!canEdit()"
        [attr.aria-label]="tip()"
        (click)="$event.stopPropagation(); state.set('open')"
      >
        <ng-container *ngTemplateOutlet="value" />
      </button>
      <app-mobile-bottom-sheet
        [open]="state() === 'open'"
        [title]="tip()"
        (dismissed)="state.set('closed')"
      >
        <app-issue-option-list [field]="field()" [ids]="[i.id]" (done)="state.set('closed')" />
      </app-mobile-bottom-sheet>
    } @else {
      <hlm-popover
        align="start"
        sideOffset="4"
        [state]="state()"
        (stateChanged)="state.set($event)"
      >
        <button
          hlmPopoverTrigger
          type="button"
          class="focus-visible:ring-ring inline-flex items-center gap-1.5 rounded-md outline-none focus-visible:ring-2 disabled:pointer-events-none"
          [class]="
            chip()
              ? 'text-[12.5px]'
              : 'hover:bg-accent ' +
                (showLabel()
                  ? 'h-7 px-1.5 text-[13px]'
                  : field() === 'estimate'
                    ? 'text-muted-foreground h-6 min-w-6 justify-center px-1 text-xs tabular-nums'
                    : 'size-6 justify-center')
          "
          [disabled]="!canEdit()"
          [hlmTooltip]="tip()"
          [tooltipDisabled]="showLabel() || chip() || !canEdit()"
          [attr.aria-label]="tip()"
          (click)="$event.stopPropagation()"
        >
          <ng-container *ngTemplateOutlet="value" />
        </button>
        <hlm-popover-content
          *hlmPopoverPortal="let ctx"
          class="w-60 p-0"
          (click)="$event.stopPropagation()"
        >
          <app-issue-option-list [field]="field()" [ids]="[i.id]" (done)="state.set('closed')" />
        </hlm-popover-content>
      </hlm-popover>
    }

    <ng-template #value>
      @switch (field()) {
        @case ('status') {
          @if (chip()) {
            <v3-status [status]="i.status" />
            @if (canEdit() && caret()) {
              <svg [lucideIcon]="chevron" [size]="12" class="text-faint" aria-hidden="true"></svg>
            }
          } @else {
            <app-status-icon [status]="i.status" entity="issue" [size]="size()" />
            @if (showLabel()) {
              <span>{{ statusLabel() }}</span>
            }
          }
        }
        @case ('priority') {
          @if (chip()) {
            <v3-priority [priority]="i.priority" />
          } @else {
            <app-priority-icon [priority]="i.priority" />
            @if (showLabel()) {
              <span>{{ priorityLabel() }}</span>
            }
          }
        }
        @case ('estimate') {
          @if (chip()) {
            <v3-est [value]="i.estimate" />
          } @else {
            <app-estimate [value]="i.estimate" [tooltip]="false" />
            @if (i.estimate === undefined || i.estimate === null) {
              <app-estimate-glyph [fraction]="0" [size]="13" class="text-muted-foreground/70" />
            }
          }
        }
        @default {
          @if (i.assigneeId) {
            <app-actor-avatar [actor]="{ type: 'user', id: i.assigneeId }" [size]="avatarSize()" />
            @if (showLabel()) {
              <span class="truncate">{{ store.getUser(i.assigneeId)?.name ?? 'Unknown' }}</span>
            }
          } @else {
            <svg
              [lucideIcon]="noUser"
              [size]="avatarSize()"
              [strokeWidth]="1.5"
              class="text-muted-foreground/70"
            ></svg>
            @if (showLabel()) {
              <span class="text-muted-foreground">Unassigned</span>
            }
          }
        }
      }
    </ng-template>
  `,
})
export class IssueProp {
  protected readonly store = inject(TramaStore);
  readonly issue = input.required<Issue>();
  readonly field = input.required<PropField>();
  readonly showLabel = input(false, { transform: booleanAttribute });
  /** v3 look for the property column: the status / priority atoms (hairline box, bars) instead of the glyph. */
  readonly chip = input(false, { transform: booleanAttribute });
  /** The status chip's chevron: the property column keeps it, the subtask rows leave it out. */
  readonly caret = input(true, { transform: booleanAttribute });
  readonly size = input(14);
  readonly avatarSize = input(18);

  protected readonly state = signal<'open' | 'closed'>('closed');
  protected readonly noUser = LucideCircleUserRound;
  protected readonly chevron = LucideChevronDown;
  protected readonly canEdit = computed(() => this.store.can('member'));
  protected readonly vp = inject(Viewport);
  protected readonly statusLabel = computed(() => {
    const status = this.issue().status;
    return resolveStatusEntry(this.store.settings().statuses.issue, status)?.name ?? status;
  });
  protected readonly priorityLabel = computed(() => PRIORITY_META[this.issue().priority].label);
  protected readonly tip = computed(() => {
    const i = this.issue();
    const what =
      this.field() === 'status'
        ? `Status: ${this.statusLabel()}`
        : this.field() === 'priority'
          ? `Priority: ${this.priorityLabel()}`
          : this.field() === 'estimate'
            ? i.estimate === undefined || i.estimate === null
              ? 'Set estimate'
              : `Estimate: ${formatEstimateLong(i.estimate, this.store.estimateScale())}`
            : i.assigneeId
              ? `Assignee: ${this.store.getUser(i.assigneeId)?.name ?? 'Unknown'}`
              : 'Assign';
    return `${what}  ·  ${KEY[this.field()]}`;
  });
}

/**
 * Centered "Change status…" dialog for the issues in `IssueActions.prompt()`. Mount once per page.
 * The estimate prompt is its own dialog (v3 · 27, `EstimateDialog`).
 */
@Component({
  selector: 'app-issue-command-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmCommandImports, IssueOptionList, EstimateDialog],
  template: `
    <hlm-command-dialog
      [title]="title()"
      description="Pick a value; Esc closes."
      [state]="listOpen() ? 'open' : 'closed'"
      (stateChange)="$event === 'closed' && listOpen() && actions.closePrompt()"
      dialogContentClass="grid-cols-[minmax(0,1fr)] fixed top-[14svh] left-2 w-[calc(100vw-1rem)] max-w-none translate-y-0 sm:top-[20svh] sm:left-[calc(50vw-150px)] sm:w-[300px] sm:max-w-none mx-0"
    >
      @if (prompt(); as p) {
        @if (p.field !== 'estimate') {
          <div class="text-muted-foreground flex items-center gap-2.5 px-3 pt-2.5 pb-2 text-xs">
            <span
              class="bg-secondary border-border text-muted-foreground shrink-0 border px-1.5 py-px font-mono text-[10.5px] whitespace-nowrap"
              >{{ actions.subject(p.ids) }}</span
            >
            @if (p.ids.length === 1) {
              <span class="truncate">{{ firstTitle() }}</span>
            }
          </div>
          <app-issue-option-list [field]="p.field" [ids]="p.ids" (done)="actions.closePrompt()" />
        }
      }
    </hlm-command-dialog>
    <app-estimate-dialog />
  `,
})
export class IssueCommandDialog {
  protected readonly actions = inject(IssueActions);
  protected readonly prompt = this.actions.prompt;
  /** The list dialog serves every prompt but the estimate. */
  protected readonly listOpen = computed(() => {
    const p = this.prompt();
    return !!p && p.field !== 'estimate';
  });
  protected readonly title = computed(() => {
    const p = this.prompt();
    return p ? PROMPT_TITLE[p.field] : 'Task';
  });
  protected readonly firstTitle = computed(() => {
    const p = this.prompt();
    return p ? (this.actions.issues(p.ids)[0]?.title ?? '') : '';
  });
}
