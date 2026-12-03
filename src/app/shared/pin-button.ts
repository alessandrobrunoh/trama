import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input } from '@angular/core';
import { LucideDynamicIcon, LucidePin } from '@lucide/angular';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmTooltip } from '@spartan-ng/helm/tooltip';
import type { FavoriteType, ID } from '../core/contracts/domain';
import { FavoritesStore } from '../core/stores/favorites.store';

/**
 * Toggle that pins an entity to the sidebar's Pinned section (stored as one of the person's favorites).
 *   <app-pin-button type="issue" [subjectId]="issue.id" />
 */
@Component({
  selector: 'app-pin-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmButtonImports, HlmTooltip, LucideDynamicIcon],
  host: { class: 'inline-flex' },
  template: `
    <button
      hlmBtn
      variant="ghost"
      size="icon-sm"
      class="size-7"
      [class.size-11]="large()"
      [class]="active() ? 'text-primary' : 'text-muted-foreground'"
      type="button"
      [attr.aria-pressed]="active()"
      [attr.aria-label]="label()"
      [hlmTooltip]="label()"
      position="bottom"
      (click)="toggle()"
    >
      <svg [lucideIcon]="pin" [size]="15" [attr.fill]="active() ? 'currentColor' : 'none'"></svg>
    </button>
  `,
})
export class PinButton {
  private readonly favorites = inject(FavoritesStore);

  readonly type = input.required<FavoriteType>();
  readonly subjectId = input.required<ID>();
  readonly large = input(false, { transform: booleanAttribute });

  protected readonly pin = LucidePin;
  protected readonly active = computed(() => this.favorites.has(this.type(), this.subjectId()));
  protected readonly label = computed(() =>
    this.active() ? 'Unpin from sidebar' : 'Pin to sidebar',
  );

  protected toggle(): void {
    void this.favorites.toggle(this.type(), this.subjectId());
  }
}
