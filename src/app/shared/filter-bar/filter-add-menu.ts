// The "Add filter" menu, Linear-style: a searchable list of properties in sections; hovering one (or → / ↵)
// opens its values in a submenu beside it (the value step of `FilterMenu`). Typing searches the properties
// and every value at once ("Status › Backlog"), so a filter is one search and one ↵ away.
//
//   <app-filter-add-button entity="issue" variant="button" [filters]="filters()" [items]="items()"
//     (filtersChange)="filters.set($event)" />
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  LucideCheck,
  LucideChevronRight,
  LucideDynamicIcon,
  LucideListFilter,
  LucidePlus,
} from '@lucide/angular';
import { HlmPopoverImports } from '@spartan-ng/helm/popover';
import { HlmTooltip } from '@spartan-ng/helm/tooltip';
import {
  TramaStore,
  buildFilter,
  filterFields,
  operatorOf,
  replaceFilter,
  valuesOf,
  type FieldDef,
  type FilterOp,
  type Queryable,
  type QueryContext,
  type ViewEntity,
  type ViewFilter,
} from '../../core';
import { OptionLeading, type PickOption } from '../../features/views/option-controls';
import { fieldOptions } from '../../features/views/view-model';
import { iconOfField } from './filter-fields';
import { FilterMenu } from './filter-menu';

/** Sections of the property list (fields not named here go to a last section, dates after them). */
const SECTIONS: Readonly<Record<ViewEntity, readonly (readonly string[])[]>> = {
  issue: [
    ['status', 'assigneeId', 'reporterId', 'priority', 'estimate', 'labels', 'kind', 'source'],
    ['projectId', 'milestoneIds'],
    ['thread', 'subtasks'],
    ['dueDate', 'createdAt', 'updatedAt', 'completedAt'],
  ],
  project: [
    ['status', 'leadId', 'priority', 'labels'],
    ['targetDate', 'startDate', 'createdAt', 'updatedAt'],
  ],
};

/** Value kinds the search lists directly (one row per value). */
const LISTED = new Set(['enum', 'id', 'multi-id', 'tags']);
/** Delay before hovering another property swaps an open submenu (room to move the pointer into it). */
const HOVER_SWAP_MS = 140;

type Row =
  | { kind: 'field'; key: string; def: FieldDef; used: boolean; first: boolean }
  | {
      kind: 'value';
      key: string;
      def: FieldDef;
      option: PickOption;
      checked: boolean;
      first: boolean;
    };

let nextId = 0;

@Component({
  selector: 'app-filter-add-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideDynamicIcon, FilterMenu, OptionLeading],
  host: {
    class: 'relative block text-[13px]',
    '[class.w-60]': '!wide()',
    '[class.w-full]': 'wide()',
    '(keydown)': 'onKey($event)',
  },
  template: `
    <div class="border-border flex h-10 items-center gap-2 border-b px-3">
      <input
        #search
        type="text"
        class="placeholder:text-faint caret-primary min-w-0 flex-1 bg-transparent text-[13px] outline-hidden"
        role="combobox"
        aria-expanded="true"
        autocomplete="off"
        aria-label="Add filter"
        placeholder="Add filter…"
        [attr.aria-controls]="uid + '-list'"
        [attr.aria-activedescendant]="rows().length ? uid + '-' + active() : null"
        [value]="query()"
        (input)="setQuery($any($event.target).value)"
      />
      <kbd
        class="border-border text-faint inline-flex h-[18px] min-w-[18px] items-center justify-center border px-1 font-mono text-[10px]"
        >F</kbd
      >
    </div>
    <div
      #list
      class="max-h-[min(60vh,440px)] overflow-y-auto py-1"
      role="listbox"
      [id]="uid + '-list'"
      (scroll)="closeFly()"
    >
      @for (r of rows(); track r.key; let i = $index) {
        @if (r.first && i > 0) {
          <div class="bg-border mx-2 my-1 h-px" role="separator"></div>
        }
        <div
          role="option"
          class="mx-1 flex h-8 cursor-default items-center gap-2.5 px-2 select-none"
          [id]="uid + '-' + i"
          [attr.data-row]="i"
          [class.bg-selected]="i === active()"
          [attr.aria-selected]="r.kind === 'value' ? r.checked : null"
          [attr.aria-haspopup]="r.kind === 'field' ? 'listbox' : null"
          [attr.aria-expanded]="r.kind === 'field' ? fly()?.field === r.def.field : null"
          (mousedown)="$event.preventDefault()"
          (mouseenter)="hover(i)"
          (click)="activate(i, true)"
        >
          @if (r.kind === 'field') {
            <svg
              [lucideIcon]="iconOf(r.def.field)"
              [size]="15"
              class="text-muted-foreground shrink-0"
            ></svg>
            <span class="min-w-0 flex-1 truncate">{{ r.def.label }}</span>
            @if (r.used) {
              <span class="bg-delta-line size-1.5 shrink-0 rounded-full" aria-label="In use"></span>
            }
            <svg [lucideIcon]="nextIcon" [size]="14" class="text-faint shrink-0"></svg>
          } @else {
            <span
              class="border-border-strong flex size-3.5 shrink-0 items-center justify-center border"
              [class]="r.checked ? 'bg-primary border-primary text-primary-foreground' : ''"
              aria-hidden="true"
            >
              @if (r.checked) {
                <svg [lucideIcon]="checkIcon" [size]="11"></svg>
              }
            </span>
            <span class="text-muted-foreground shrink-0">{{ r.def.label }}</span>
            <svg [lucideIcon]="nextIcon" [size]="12" class="text-faint -mx-1 shrink-0"></svg>
            <app-option-leading [option]="r.option" />
            <span class="min-w-0 truncate">{{ r.option.label }}</span>
          }
        </div>
      } @empty {
        <div class="text-faint px-3 py-4 text-center text-[12px]">No matching filters</div>
      }
    </div>

    @if (fly(); as f) {
      <div
        class="bg-secondary border-border-strong shadow-pop absolute z-10 border"
        [class]="f.left ? 'right-full mr-1.5' : 'left-full ml-1.5'"
        [style.top.px]="f.top"
        (mouseenter)="keepFly()"
      >
        <app-filter-menu
          [entity]="entity()"
          [filters]="filters()"
          [extended]="extended()"
          [items]="items()"
          [ctx]="ctx()"
          [field]="f.field"
          [nested]="true"
          [autofocus]="f.focus"
          (filtersChange)="filtersChange.emit($event)"
          (back)="backFromFly()"
          (done)="done.emit()"
        />
      </div>
    }
  `,
})
export class FilterAddMenu {
  private readonly store = inject(TramaStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly entity = input<ViewEntity>('issue');
  readonly filters = input<readonly ViewFilter[]>([]);
  readonly extended = input(false);
  readonly items = input<readonly Queryable[]>([]);
  readonly ctx = input<QueryContext>({});
  readonly wide = input(false);

  readonly filtersChange = output<ViewFilter[]>();
  readonly done = output<void>();

  protected readonly uid = `fa${nextId++}`;
  protected readonly query = signal('');
  protected readonly active = signal(0);
  /** The open submenu: its property, where it sits, and whether it took the keyboard. */
  protected readonly fly = signal<{
    field: string;
    top: number;
    focus: boolean;
    left: boolean;
  } | null>(null);
  private swapTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly iconOf = iconOfField;
  protected readonly nextIcon = LucideChevronRight;
  protected readonly checkIcon = LucideCheck;

  private readonly fields = computed(() => filterFields(this.entity(), this.extended()));
  /** The properties in their sections. */
  private readonly sections = computed<FieldDef[][]>(() => {
    const defs = this.fields();
    const byField = new Map(defs.map((d) => [d.field, d]));
    const placed = new Set<string>();
    const out: FieldDef[][] = [];
    for (const names of SECTIONS[this.entity()]) {
      const section = names.flatMap((n) => {
        const d = byField.get(n);
        if (!d) return [];
        placed.add(n);
        return [d];
      });
      if (section.length) out.push(section);
    }
    const rest = defs.filter((d) => !placed.has(d.field));
    if (rest.length) out.push(rest);
    return out;
  });

  protected readonly rows = computed<Row[]>(() => {
    const q = this.query().trim().toLowerCase();
    const used = new Set(this.filters().map((f) => f.field));
    if (!q) {
      return this.sections().flatMap((section) =>
        section.map((def, i) => ({
          kind: 'field' as const,
          key: def.field,
          def,
          used: used.has(def.field),
          first: i === 0,
        })),
      );
    }
    const fieldRows: Row[] = this.fields()
      .filter((d) => d.label.toLowerCase().includes(q))
      .map((def, i) => ({
        kind: 'field',
        key: def.field,
        def,
        used: used.has(def.field),
        first: i === 0,
      }));
    const valueRows: Row[] = [];
    for (const def of this.fields()) {
      if (!LISTED.has(def.kind)) continue;
      const selected = this.selectedOf(def);
      for (const option of fieldOptions(this.store, this.entity(), def.field)) {
        if (!`${option.label} ${option.hint ?? ''}`.toLowerCase().includes(q)) continue;
        valueRows.push({
          kind: 'value',
          key: `${def.field}:${option.value}`,
          def,
          option,
          checked: selected.has(option.value),
          first: valueRows.length === 0,
        });
        if (valueRows.length >= 40) break;
      }
    }
    return [...fieldRows, ...valueRows];
  });

  constructor() {
    // Keep the highlighted row on screen while the arrows move it.
    effect(() => {
      const i = this.active();
      queueMicrotask(() => this.rowEl(i)?.scrollIntoView({ block: 'nearest' }));
    });
    setTimeout(() => this.searchEl()?.focus());
    inject(DestroyRef).onDestroy(() => clearTimeout(this.swapTimer));
  }

  // ───────────────────────── list ─────────────────────────

  protected setQuery(value: string): void {
    this.query.set(value);
    this.active.set(0);
    this.closeFly();
  }

  /** Pointer over a row: highlight it; a property opens its submenu (after a beat if another is open). */
  protected hover(i: number): void {
    this.active.set(i);
    clearTimeout(this.swapTimer);
    const r = this.rows()[i];
    if (!r || r.kind !== 'field') {
      if (this.fly()) this.swapTimer = setTimeout(() => this.closeFly(), HOVER_SWAP_MS);
      return;
    }
    if (this.fly()?.field === r.def.field) return;
    if (this.fly()) this.swapTimer = setTimeout(() => this.openFly(i, false), HOVER_SWAP_MS);
    else this.openFly(i, false);
  }

  protected keepFly(): void {
    clearTimeout(this.swapTimer);
  }

  protected activate(i: number, pointer: boolean): void {
    const r = this.rows()[i];
    if (!r) return;
    this.active.set(i);
    if (r.kind === 'field') {
      this.openFly(i, !pointer || this.fly()?.field === r.def.field);
      return;
    }
    this.toggle(r.def, r.option.value);
  }

  private openFly(i: number, focus: boolean): void {
    clearTimeout(this.swapTimer);
    const r = this.rows()[i];
    const row = this.rowEl(i);
    if (!r || r.kind !== 'field' || !row) return;
    const box = this.host.nativeElement.getBoundingClientRect();
    const rowTop = row.getBoundingClientRect().top;
    // Room for the submenu below the row; otherwise it moves up so it stays on screen.
    const room = window.innerHeight - rowTop - 12;
    const shift = Math.max(0, 380 - room);
    // Beside the menu on the right, or on the left when the menu sits near the right edge.
    const left = box.right + 300 > window.innerWidth && box.left > 300;
    this.fly.set({
      field: r.def.field,
      top: Math.round(rowTop - box.top - 5 - shift),
      focus,
      left,
    });
  }

  protected closeFly(): void {
    clearTimeout(this.swapTimer);
    if (this.fly()) this.fly.set(null);
  }

  protected backFromFly(): void {
    this.closeFly();
    this.searchEl()?.focus();
  }

  // ───────────────────────── editing ─────────────────────────

  private selectedOf(def: FieldDef): Set<string> {
    const f = this.filters().find((x) => x.field === def.field);
    return new Set(f ? valuesOf(f) : []);
  }

  /** Tick or untick a value from the search results (the filter keeps its "is not" / "includes all"). */
  private toggle(def: FieldDef, value: string): void {
    const f = this.filters().find((x) => x.field === def.field);
    const op = f ? operatorOf(f, def.kind) : 'in';
    const keep: FilterOp = op === 'not_in' || op === 'all' ? op : 'in';
    const have = f && (op === 'in' || op === 'not_in' || op === 'all') ? valuesOf(f) : [];
    const values = have.includes(value) ? have.filter((v) => v !== value) : [...have, value];
    this.filtersChange.emit(
      replaceFilter(
        this.filters(),
        def.field,
        values.length ? buildFilter(def.field, keep, values) : null,
      ),
    );
  }

  // ───────────────────────── keyboard ─────────────────────────

  protected onKey(e: KeyboardEvent): void {
    // Keys inside the submenu are its own.
    if ((e.target as HTMLElement).closest('app-filter-menu')) return;
    const rows = this.rows();
    switch (e.key) {
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        this.done.emit();
        return;
      case 'ArrowDown':
      case 'ArrowUp': {
        if (!rows.length) return;
        e.preventDefault();
        this.closeFly();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        this.active.update((i) => (i + step + rows.length) % rows.length);
        return;
      }
      case 'Enter':
        if (!rows.length) return;
        e.preventDefault();
        this.activate(this.active(), false);
        return;
      case 'ArrowRight':
        if (rows[this.active()]?.kind === 'field') {
          e.preventDefault();
          this.activate(this.active(), false);
        }
        return;
      case 'ArrowLeft':
        if (this.fly()) {
          e.preventDefault();
          this.closeFly();
        }
        return;
    }
  }

  private rowEl(i: number): HTMLElement | null {
    return this.host.nativeElement.querySelector<HTMLElement>(`[data-row="${i}"]`);
  }

  private searchEl(): HTMLInputElement | null {
    return this.host.nativeElement.querySelector<HTMLInputElement>('input');
  }
}

/**
 * The trigger of the "Add filter" menu: the toolbar's Filter button (`button`, `icon`) or the "+" after the
 * chips (`plus`). `open()` is the F shortcut.
 */
@Component({
  selector: 'app-filter-add-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmPopoverImports, HlmTooltip, LucideDynamicIcon, FilterMenu],
  host: { class: 'contents' },
  template: `
    @if (inline()) {
      <app-filter-menu
        [entity]="entity()"
        [filters]="filters()"
        [extended]="extended()"
        [items]="items()"
        [ctx]="ctx()"
        [wide]="true"
        (filtersChange)="filtersChange.emit($event)"
        (done)="isOpen.set(false)"
      />
    } @else {
      <hlm-popover
        class="contents"
        [align]="align()"
        [sideOffset]="6"
        [state]="isOpen() ? 'open' : 'closed'"
        (stateChanged)="isOpen.set($event === 'open')"
      >
        @switch (variant()) {
          @case ('plus') {
            <button
              hlmPopoverTrigger
              type="button"
              class="border-border text-muted-foreground hover:text-foreground hover:bg-hover aria-expanded:bg-hover flex size-7 shrink-0 items-center justify-center border outline-none focus-visible:ring-1 focus-visible:ring-ring"
              aria-label="Add filter"
              aria-keyshortcuts="f"
              hlmTooltip="Add filter · F"
            >
              <svg [lucideIcon]="plusIcon" [size]="14"></svg>
            </button>
          }
          @default {
            <button
              hlmPopoverTrigger
              type="button"
              class="border-border text-muted-foreground hover:text-foreground hover:bg-hover aria-expanded:bg-hover aria-expanded:text-foreground flex h-7 shrink-0 items-center gap-1.5 border px-2 text-[12.5px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
              [class.border-delta-line/50]="count() > 0"
              [class.text-foreground]="count() > 0"
              aria-keyshortcuts="f"
              [attr.aria-label]="count() ? 'Filter, ' + count() + ' active' : 'Filter'"
              hlmTooltip="Filter · F"
            >
              <svg [lucideIcon]="filterIcon" [size]="14"></svg>
              <span class="max-sm:hidden">Filter</span>
              @if (count() > 0) {
                <span
                  class="bg-delta-line/15 text-delta min-w-4 px-1 text-center text-[11px] tabular-nums"
                  >{{ count() }}</span
                >
              }
            </button>
          }
        }
        <hlm-popover-content *hlmPopoverPortal class="w-auto gap-0 overflow-visible p-0">
          <app-filter-menu
            [entity]="entity()"
            [filters]="filters()"
            [extended]="extended()"
            [items]="items()"
            [ctx]="ctx()"
            [wide]="false"
            (filtersChange)="filtersChange.emit($event)"
            (done)="isOpen.set(false)"
          />
        </hlm-popover-content>
      </hlm-popover>
    }
  `,
})
export class FilterAddButton {
  readonly entity = input<ViewEntity>('issue');
  readonly filters = input<readonly ViewFilter[]>([]);
  readonly extended = input(false);
  readonly items = input<readonly Queryable[]>([]);
  readonly ctx = input<QueryContext>({});
  readonly variant = input<'button' | 'plus'>('button');
  /** Which edge of the trigger the menu lines up with (`end` for a button at the right of a toolbar). */
  readonly align = input<'start' | 'end'>('start');
  /** Active filters, shown on the Filter button. */
  readonly count = input(0);
  /** Render the picker body directly inside a host dialog (used by the mobile bottom sheet). */
  readonly inline = input(false);
  readonly filtersChange = output<ViewFilter[]>();

  protected readonly isOpen = signal(false);
  protected readonly filterIcon = LucideListFilter;
  protected readonly plusIcon = LucidePlus;

  open(): void {
    this.isOpen.set(true);
  }
}
