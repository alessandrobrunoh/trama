// The shell of one filter chip, Linear-style: one box split into segments by hairlines,
// "[icon Status] [is] [● Backlog] [×]". The owner projects the segments (each one its own trigger); the
// chip draws the remove segment at the end.
// `CHIP_SEGMENT` is the class of one segment's button or span.
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { LucideDynamicIcon, LucideX } from '@lucide/angular';

/** Class of a segment (a button or a plain span) inside a chip. */
export const CHIP_SEGMENT =
  'flex h-full max-w-64 items-center gap-1.5 px-2 outline-none not-first:border-l not-first:border-border focus-visible:bg-hover disabled:pointer-events-none';
/** A segment that opens something. */
export const CHIP_SEGMENT_BUTTON = `${CHIP_SEGMENT} hover:bg-hover hover:text-foreground aria-expanded:bg-hover aria-expanded:text-foreground`;

@Component({
  selector: 'app-filter-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideDynamicIcon],
  host: {
    class:
      'inline-flex h-7 shrink-0 items-stretch overflow-hidden border text-[12.5px] leading-none whitespace-nowrap',
    '[class]': 'active() ? "border-border-strong bg-card" : "border-border bg-transparent"',
    '[attr.role]': '"group"',
    '[attr.aria-label]': 'label()',
  },
  template: `
    <ng-content />
    @if (removable()) {
      <button
        type="button"
        class="border-border text-muted-foreground hover:text-foreground hover:bg-hover flex w-7 items-center justify-center border-l outline-none focus-visible:bg-hover"
        [attr.aria-label]="'Remove ' + label() + ' filter'"
        (click)="removed.emit()"
      >
        <svg [lucideIcon]="xIcon" [size]="13"></svg>
      </button>
    }
  `,
})
export class FilterChip {
  /** Accessible name: "Status is any of 3 statuses". */
  readonly label = input.required<string>();
  /** The chip narrows the list. */
  readonly active = input(false);
  readonly removable = input(true);
  readonly removed = output<void>();

  protected readonly xIcon = LucideX;
}
