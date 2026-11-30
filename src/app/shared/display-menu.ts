// The "Display" button of a list toolbar (Linear-style) and the rows its popover is made of:
//
//   <app-display-button [changed]="!isDefault()">
//     <app-display-row label="Grouping">
//       <app-display-select label="Grouping" [options]="…" [value]="…" (valueChange)="…" />
//     </app-display-row>
//     <app-display-toggle label="Show empty groups" [checked]="…" (checkedChange)="…" />
//   </app-display-button>
//
// The page owns the options; these only draw them.
import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { LucideChevronDown, LucideDynamicIcon, LucideSlidersHorizontal } from '@lucide/angular';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { HlmPopoverImports } from '@spartan-ng/helm/popover';
import { HlmSwitchImports } from '@spartan-ng/helm/switch';
import { HlmTooltip } from '@spartan-ng/helm/tooltip';

@Component({
  selector: 'app-display-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmPopoverImports, HlmTooltip, LucideDynamicIcon],
  host: { class: 'contents' },
  template: `
    <hlm-popover
      class="contents"
      align="end"
      [sideOffset]="6"
      [state]="open() ? 'open' : 'closed'"
      (stateChanged)="open.set($event === 'open')"
    >
      <button
        hlmPopoverTrigger
        type="button"
        class="border-border text-muted-foreground hover:text-foreground hover:bg-hover aria-expanded:bg-hover aria-expanded:text-foreground relative flex h-7 shrink-0 items-center gap-1.5 border px-2 text-[12.5px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
        hlmTooltip="Display options"
        aria-label="Display options"
      >
        <svg [lucideIcon]="icon" [size]="14"></svg>
        <span class="max-sm:hidden">Display</span>
        @if (changed()) {
          <span class="bg-delta-line absolute -top-[3px] -right-[3px] size-1.5 rounded-full" aria-hidden="true"></span>
        }
      </button>
      <hlm-popover-content *hlmPopoverPortal class="w-[300px] gap-0 p-0">
        <div class="flex flex-col py-1.5 text-[13px]">
          <ng-content />
        </div>
      </hlm-popover-content>
    </hlm-popover>
  `,
})
export class DisplayButton {
  /** The options differ from the defaults: a dot on the button. */
  readonly changed = input(false);
  protected readonly open = signal(false);
  protected readonly icon = LucideSlidersHorizontal;
}

/** One labelled row: the label on the left, the control (a select, a segmented switch) on the right. */
@Component({
  selector: 'app-display-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-h-9 items-center gap-3 px-3.5' },
  template: `
    <span class="text-muted-foreground min-w-0 flex-1 truncate">{{ label() }}</span>
    <ng-content />
  `,
})
export class DisplayRow {
  readonly label = input.required<string>();
}

/** A row with a switch. */
@Component({
  selector: 'app-display-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmSwitchImports],
  host: { class: 'block' },
  template: `
    <label class="hover:bg-hover flex min-h-9 cursor-pointer items-center gap-3 px-3.5">
      <span class="text-muted-foreground min-w-0 flex-1 truncate">{{ label() }}</span>
      <hlm-switch [checked]="checked()" (checkedChange)="checkedChange.emit($event)" [attr.aria-label]="label()" />
    </label>
  `,
})
export class DisplayToggle {
  readonly label = input.required<string>();
  readonly checked = input(false);
  readonly checkedChange = output<boolean>();
}

/** A section heading inside the popover. */
@Component({
  selector: 'app-display-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="border-border mt-1.5 border-t pt-2.5"></div>
    @if (label()) {
      <div class="text-faint px-3.5 pb-1.5 text-[11.5px] font-medium">{{ label() }}</div>
    }
    <ng-content />
  `,
})
export class DisplaySection {
  readonly label = input('');
}

export interface DisplayOption<T extends string = string> {
  value: T;
  label: string;
}

/** A custom select inside a display row: a button with the current value, a radio menu of the options. */
@Component({
  selector: 'app-display-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmDropdownMenuImports, LucideDynamicIcon],
  host: { class: 'inline-flex' },
  template: `
    <button
      type="button"
      class="border-border text-foreground hover:bg-hover aria-expanded:bg-hover focus-visible:ring-ring flex h-7 min-w-[124px] items-center gap-2 border px-2 text-[12.5px] outline-none focus-visible:ring-1"
      [hlmDropdownMenuTrigger]="menu"
      align="end"
      [attr.aria-label]="label() + ': ' + current()"
    >
      <span class="min-w-0 flex-1 truncate text-left">{{ current() }}</span>
      <svg [lucideIcon]="chevron" [size]="13" class="text-faint shrink-0"></svg>
    </button>
    <ng-template #menu>
      <hlm-dropdown-menu class="min-w-44">
        @for (o of options(); track o.value) {
          <button hlmDropdownMenuRadio [checked]="o.value === value()" [keepOpen]="false" (triggered)="valueChange.emit(o.value)">
            {{ o.label }}
            <hlm-dropdown-menu-radio-indicator />
          </button>
        }
      </hlm-dropdown-menu>
    </ng-template>
  `,
})
export class DisplaySelect {
  readonly label = input('');
  readonly options = input.required<readonly DisplayOption[]>();
  readonly value = input.required<string>();
  readonly valueChange = output<string>();

  protected readonly chevron = LucideChevronDown;
  protected readonly current = computed(
    () => this.options().find((o) => o.value === this.value())?.label ?? '',
  );
}

export const DisplayMenuImports = [DisplayButton, DisplayRow, DisplayToggle, DisplaySection, DisplaySelect] as const;
