import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input } from '@angular/core';
import { HlmTooltip } from '@spartan-ng/helm/tooltip';
import type { EstimateScale } from '../core/contracts/domain';
import { estimateFraction, estimateTooltip, formatEstimate, formatEstimateLong } from '../core/estimates';
import { TramaStore } from '../core/stores/trama.store';

/**
 * Estimate scale glyph: six pips filled from the left, matching the estimate controls in the Pen screens.
 * `fraction` is 0..1 (see `estimateFraction`).
 */
@Component({
  selector: 'app-estimate-glyph',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'inline-flex shrink-0 items-center align-middle',
    '[style.width.px]': 'size() * 1.65',
    '[style.height.px]': 'size()',
    'aria-hidden': 'true',
  },
  template: `
    <span class="flex h-[70%] w-full items-end gap-px">
      @for (pip of pips; track pip) {
        <span
          class="min-w-0 flex-1 self-stretch"
          [class]="pip < filled() ? 'bg-current' : 'bg-border-strong'"
        ></span>
      }
    </span>
  `,
})
export class EstimateGlyph {
  readonly fraction = input(0);
  readonly size = input(13);
  protected readonly pips = [0, 1, 2, 3, 4, 5];
  protected readonly filled = computed(() => Math.round(this.fraction() * this.pips.length));
}

/**
 * An estimate: glyph + formatted value ("3", "M"), muted. Tooltip "3 points · Fibonacci scale".
 *   <app-estimate [value]="issue.estimate" />                (scale defaults to the workspace's)
 *   <app-estimate [value]="3" scale="tshirt" long />         → "M · 3 points"
 * Renders nothing when the value is empty (unless `placeholder` is set).
 */
@Component({
  selector: 'app-estimate',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EstimateGlyph, HlmTooltip],
  host: { class: 'text-muted-foreground inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums' },
  template: `
    @if (hasValue()) {
      <span class="inline-flex items-center gap-1" [hlmTooltip]="tip()" [tooltipDisabled]="!tooltip()">
        <app-estimate-glyph [fraction]="fraction()" [size]="size()" />
        <span [class.text-foreground]="long()">{{ text() }}</span>
      </span>
    } @else if (placeholder()) {
      <span class="inline-flex items-center gap-1 opacity-70">
        <app-estimate-glyph [fraction]="0" [size]="size()" />
        <span>{{ placeholder() }}</span>
      </span>
    }
  `,
})
export class Estimate {
  private readonly store = inject(TramaStore);
  readonly value = input<number | null | undefined>();
  /** Defaults to the workspace's estimate scale. */
  readonly scale = input<EstimateScale>();
  /** "3 points" / "M · 3 points" instead of "3" / "M". */
  readonly long = input(false, { transform: booleanAttribute });
  /** Hover tooltip (on by default). */
  readonly tooltip = input(true, { transform: booleanAttribute });
  /** Text shown (with an empty glyph) when there is no value. */
  readonly placeholder = input<string>();
  readonly size = input(13);

  private readonly sc = computed(() => this.scale() ?? this.store.estimateScale());
  protected readonly hasValue = computed(() => {
    const v = this.value();
    return v !== null && v !== undefined && Number.isFinite(v);
  });
  protected readonly text = computed(() => (this.long() ? formatEstimateLong(this.value(), this.sc()) : formatEstimate(this.value(), this.sc())));
  protected readonly tip = computed(() => estimateTooltip(this.value(), this.sc()));
  protected readonly fraction = computed(() => estimateFraction(this.value(), this.sc()));
}
