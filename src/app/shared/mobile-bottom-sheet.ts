import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';

/**
 * Mobile-only dialog sheet shell for controls that otherwise use a popover.
 * The dialog primitive supplies focus management, Escape/backdrop dismissal,
 * swipe-to-close, and keyboard-aware viewport positioning.
 */
@Component({
  selector: 'app-mobile-bottom-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmDialogImports],
  template: `
    <hlm-dialog [state]="open() ? 'open' : 'closed'" (closed)="dismissed.emit()">
      <hlm-dialog-content
        *hlmDialogPortal
        class="max-h-[84dvh] w-full max-w-none gap-0 overflow-y-auto p-0"
        [showCloseButton]="false"
      >
        <div class="border-border flex min-h-14 items-center justify-between border-b px-4">
          <h2 class="text-foreground text-base font-medium">{{ title() }}</h2>
          <button type="button" class="text-muted-foreground min-h-11 px-3" hlmDialogClose>
            Done
          </button>
        </div>
        <ng-content />
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class MobileBottomSheet {
  readonly open = input(false);
  readonly title = input.required<string>();
  readonly dismissed = output<void>();
}
