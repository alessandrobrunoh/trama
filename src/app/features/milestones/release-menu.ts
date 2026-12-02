// The "⋯" of a release on the project page: rename, description, target date, move up / down, delete.
// Renaming and the description are edited in place by the host, so those two only emit.
import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import {
  LucideCalendar,
  LucideDynamicIcon,
  LucideEllipsis,
  LucideMoveDown,
  LucideMoveUp,
  LucidePencil,
  LucideText,
  LucideTrash2,
} from '@lucide/angular';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import type { Milestone } from '../../core';
import { DATE_PRESETS } from '../../shared/date-picker';
import { MilestoneActions } from './milestone-actions';

@Component({
  selector: 'app-release-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmDropdownMenuImports, LucideDynamicIcon],
  host: { class: 'inline-flex shrink-0' },
  template: `
    @let m = ms();
    <button
      type="button"
      class="text-faint hover:text-foreground hover:bg-hover focus-visible:ring-ring inline-flex size-6 items-center justify-center outline-none focus-visible:ring-2"
      [attr.aria-label]="'Actions for ' + m.name"
      [hlmDropdownMenuTrigger]="menu"
      align="end"
    >
      <svg [lucideIcon]="moreIcon" [size]="14" aria-hidden="true"></svg>
    </button>

    <ng-template #menu>
      <hlm-dropdown-menu class="w-52">
        <hlm-dropdown-menu-group>
          <button hlmDropdownMenuItem (triggered)="rename.emit()">
            <svg [lucideIcon]="pencilIcon" [size]="14" class="text-muted-foreground"></svg>Rename
          </button>
          <button hlmDropdownMenuItem (triggered)="describe.emit()">
            <svg [lucideIcon]="textIcon" [size]="14" class="text-muted-foreground"></svg>Edit description
          </button>
          <button hlmDropdownMenuItem [hlmDropdownMenuSubTrigger]="dateSub">
            <svg [lucideIcon]="calIcon" [size]="14" class="text-muted-foreground"></svg>Target date
            <hlm-dropdown-menu-item-sub-indicator />
          </button>
        </hlm-dropdown-menu-group>
        <hlm-dropdown-menu-separator />
        <hlm-dropdown-menu-group>
          <button hlmDropdownMenuItem [disabled]="index() === 0" (triggered)="actions.move(m, -1)">
            <svg [lucideIcon]="upIcon" [size]="14" class="text-muted-foreground"></svg>Move up
          </button>
          <button hlmDropdownMenuItem [disabled]="index() >= count() - 1" (triggered)="actions.move(m, 1)">
            <svg [lucideIcon]="downIcon" [size]="14" class="text-muted-foreground"></svg>Move down
          </button>
        </hlm-dropdown-menu-group>
        <hlm-dropdown-menu-separator />
        <button hlmDropdownMenuItem variant="destructive" (triggered)="actions.remove(m)">
          <svg [lucideIcon]="trashIcon" [size]="14"></svg>Delete release
        </button>
      </hlm-dropdown-menu>
    </ng-template>

    <ng-template #dateSub>
      <hlm-dropdown-menu-sub class="w-44">
        @for (d of presets; track d.label) {
          <button hlmDropdownMenuItem (triggered)="actions.setDate(m, d.at())">{{ d.label }}</button>
        }
        @if (m.targetDate) {
          <hlm-dropdown-menu-separator />
          <button hlmDropdownMenuItem (triggered)="actions.setDate(m, null)">
            <span class="text-muted-foreground">Clear date</span>
          </button>
        }
      </hlm-dropdown-menu-sub>
    </ng-template>
  `,
})
export class ReleaseMenu {
  protected readonly actions = inject(MilestoneActions);

  readonly ms = input.required<Milestone>();
  /** Position among the project's releases, for move up / down. */
  readonly index = input(0);
  readonly count = input(1);

  readonly rename = output<void>();
  readonly describe = output<void>();

  protected readonly presets = DATE_PRESETS;
  protected readonly moreIcon = LucideEllipsis;
  protected readonly pencilIcon = LucidePencil;
  protected readonly textIcon = LucideText;
  protected readonly calIcon = LucideCalendar;
  protected readonly upIcon = LucideMoveUp;
  protected readonly downIcon = LucideMoveDown;
  protected readonly trashIcon = LucideTrash2;
}
