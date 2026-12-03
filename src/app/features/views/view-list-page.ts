import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideChartGantt, LucideDynamicIcon, LucideKanban, LucideLayers, LucideList, LucideLock, LucidePlus, LucideStar, LucideUsers } from '@lucide/angular';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmTooltip } from '@spartan-ng/helm/tooltip';
import { FavoritesStore, TramaStore, UiStore, queryItems, type SavedView } from '../../core';
import { TopBarActions } from '../../layout/page-chrome';
import { EmptyState } from '../../shared/empty-state';
import { Kbd } from '../../shared/kbd';
import { PageHeader } from '../../shared/page-header';
import { RelativeTimePipe } from '../../shared/pipes';
import { V3NameAvatar } from './view-atoms';
import { ENTITY_ICON, ENTITY_LABEL, describeFilters } from './view-model';

interface ViewSection {
  id: string;
  title: string;
  views: SavedView[];
}

/** Saved views, split into "Your views" and "Shared with the workspace". */
@Component({
  selector: 'app-view-list-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, HlmButtonImports, HlmTooltip, LucideDynamicIcon, PageHeader, Kbd, EmptyState, V3NameAvatar, RelativeTimePipe, TopBarActions],
  host: { class: 'flex h-full min-h-0 flex-col' },
  template: `
    <ng-template appTopBarActions>
      @if (canEdit()) {
        <button hlmBtn (click)="create()">
          <svg [lucideIcon]="plus" [size]="14"></svg>
          <span>New view</span>
          <app-kbd keys="c" class="max-sm:hidden" />
        </button>
      }
    </ng-template>

    <app-page-header class="hidden md:block" title="Views" [description]="description()" />

    <main class="flex flex-col gap-3 px-4 pt-3 pb-2 md:hidden">
      <header class="flex items-end gap-3">
        <div class="min-w-0 flex-1">
          <p class="font-mono text-[10px] leading-4 text-faint uppercase">
            {{ store.workspace()?.name }} · {{ views().length }} views
          </p>
          <h1 class="font-title text-[24px] leading-7 text-foreground">Views</h1>
        </div>
        @if (canEdit()) {
          <button type="button" class="grid size-11 shrink-0 place-items-center border border-border" aria-label="Create view" (click)="create()">
            <svg [lucideIcon]="plus" [size]="20" aria-hidden="true"></svg>
          </button>
        }
      </header>
      <div class="-mx-1 flex min-w-0 gap-2 overflow-x-auto px-1" role="group" aria-label="View scope">
        @for (scope of mobileScopes(); track scope.id) {
          <button
            type="button"
            class="min-h-9 shrink-0 border px-3 font-mono text-[11px]"
            [class]="mobileScope() === scope.id ? 'border-border-strong bg-hover text-foreground' : 'border-border text-muted-foreground'"
            [attr.aria-pressed]="mobileScope() === scope.id"
            (click)="mobileScope.set(scope.id)"
          >
            {{ scope.label }} {{ scope.count }}
          </button>
        }
      </div>
    </main>

    @if (views().length === 0) {
      <app-empty-state
        [icon]="layers"
        title="No saved views"
        description="A view is a saved filter over tasks or projects, shown as a list, a board or timeline. Private views stay yours; shared ones show up for everyone."
      >
        @if (canEdit()) {
          <button hlmBtn (click)="create()"><svg [lucideIcon]="plus" [size]="14"></svg>New view</button>
        }
      </app-empty-state>
    } @else {
      <div class="min-h-0 flex-1 overflow-y-auto pb-6 max-md:hidden" role="list">
        @for (s of sections(); track s.id) {
          <div
            class="border-border bg-background text-faint sticky top-0 z-10 flex h-8 items-center gap-2 border-b px-4 font-mono text-[10px] tracking-[1px] uppercase sm:px-6"
          >
            <span>{{ s.title }}</span>
            <span class="tracking-normal tabular-nums">{{ s.views.length }}</span>
          </div>
          @for (v of s.views; track v.id) {
            <a
              role="listitem"
              [routerLink]="['/', slug(), 'views', v.id]"
              [attr.data-row-id]="v.id"
              class="border-border hover:bg-hover focus-visible:bg-selected flex min-h-14 items-center gap-2 border-b px-3 py-2 outline-none sm:gap-3 sm:px-6 md:h-10 md:min-h-10 md:py-0"
              [class.bg-selected]="ui.focusedRowId() === v.id"
            >
              <svg
                [lucideIcon]="entityIcon(v)"
                [size]="14"
                class="text-muted-foreground shrink-0"
                aria-hidden="true"
              ></svg>
              <span class="text-foreground min-w-0 flex-1 truncate text-[13.5px] sm:flex-none">{{ v.name }}</span>
              <span class="text-faint hidden min-w-0 flex-1 truncate font-mono text-[11px] md:inline">{{
                summary(v)
              }}</span>
              <span class="hidden flex-1 md:hidden"></span>
              <span class="text-muted-foreground w-16 shrink-0 font-mono text-[11px] max-sm:hidden">{{
                entityLabel(v)
              }}</span>
              <span
                class="border-border text-muted-foreground inline-flex shrink-0 items-center gap-1.5 border px-2 py-0.5 font-mono text-[10.5px] leading-[14px]"
                [hlmTooltip]="'Layout: ' + layoutLabel(v)"
                position="bottom"
              >
                <svg [lucideIcon]="layoutIcon(v)" [size]="11" aria-hidden="true"></svg>
                {{ layoutLabel(v) }}
              </span>
              <span
                class="inline-flex w-[72px] shrink-0 items-center gap-1.5 font-mono text-[10.5px] leading-[14px] max-md:hidden"
                [class]="v.shared ? 'text-delta' : 'text-faint'"
                [hlmTooltip]="v.shared ? 'Shared with the workspace' : 'Private to you'"
                position="bottom"
              >
                <svg [lucideIcon]="v.shared ? usersIcon : lockIcon" [size]="11" aria-hidden="true"></svg>
                {{ v.shared ? 'Shared' : 'Private' }}
              </span>
              <v3-name-avatar [name]="ownerName(v)" [size]="20" class="max-sm:hidden" />
              <span
                class="text-faint w-24 shrink-0 text-right font-mono text-[11px] whitespace-nowrap max-sm:hidden"
                >{{ v.updatedAt | relativeTime }}</span
              >
            </a>
          }
        }
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto pb-6 md:hidden" role="list" aria-label="Saved views">
        @for (v of mobileViews(); track v.id) {
          <a
            role="listitem"
            [routerLink]="['/', slug(), 'views', v.id]"
            class="border-border flex min-h-[68px] items-center gap-3 border-b px-4 py-2.5"
          >
            <span class="grid size-[30px] shrink-0 place-items-center border border-border">
              <svg [lucideIcon]="entityIcon(v)" [size]="15" class="text-foreground" aria-hidden="true"></svg>
            </span>
            <span class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="truncate text-[14.5px] leading-5 text-foreground">{{ v.name }}</span>
              <span class="truncate font-mono text-[10px] leading-4 text-faint">{{ summary(v) }}</span>
            </span>
            <span class="shrink-0 font-mono text-[10.5px] text-faint">{{ viewCount(v) }}</span>
            <svg
              [lucideIcon]="starIcon"
              [size]="14"
              [class]="pins.has('view', v.id) ? 'shrink-0 fill-primary text-primary' : 'shrink-0 text-border-strong'"
              [attr.aria-label]="pins.has('view', v.id) ? 'Pinned view' : null"
              [attr.aria-hidden]="pins.has('view', v.id) ? null : 'true'"
            ></svg>
          </a>
        } @empty {
          <p class="border-b border-border px-4 py-5 text-sm text-muted-foreground">No views in this scope.</p>
        }
        @if (canEdit()) {
          <button type="button" class="flex min-h-12 w-full items-center gap-2 border-b border-border px-4 text-left text-sm text-primary" (click)="create()">
            <svg [lucideIcon]="plus" [size]="15" aria-hidden="true"></svg>
            New view from current filters
          </button>
        }
      </div>
    }
  `,
})
export class ViewListPage {
  readonly workspaceSlug = input<string>();

  private readonly store = inject(TramaStore);
  protected readonly ui = inject(UiStore);
  protected readonly pins = inject(FavoritesStore);
  protected readonly plus = LucidePlus;
  protected readonly starIcon = LucideStar;
  protected readonly layers = LucideLayers;
  protected readonly listIcon = LucideList;
  protected readonly boardIcon = LucideKanban;
  protected readonly timelineIcon = LucideChartGantt;
  protected readonly usersIcon = LucideUsers;
  protected readonly lockIcon = LucideLock;
  protected readonly slug = computed(() => this.store.slug() ?? this.workspaceSlug() ?? '');
  protected readonly canEdit = computed(() => this.store.can('member'));
  protected readonly mobileScope = signal<'mine' | 'workspace' | 'shared'>('mine');
  protected readonly views = computed(() =>
    this.store
      .views()
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly sections = computed<ViewSection[]>(() => {
    const me = this.store.me()?.id;
    const mine = this.views().filter((v) => v.ownerId === me);
    const shared = this.views().filter((v) => v.ownerId !== me);
    return [
      { id: 'mine', title: 'Your views', views: mine },
      { id: 'shared', title: 'Shared with the workspace', views: shared },
    ].filter((s) => s.views.length > 0);
  });
  protected readonly mobileScopes = computed(() => {
    const me = this.store.me()?.id;
    const views = this.views();
    return [
      {
        id: 'mine' as const,
        label: 'Mine',
        count: views.filter((v) => v.ownerId === me && v.sharing.visibility === 'private').length,
      },
      {
        id: 'workspace' as const,
        label: 'Workspace',
        count: views.filter((v) => v.sharing.visibility === 'workspace').length,
      },
      {
        id: 'shared' as const,
        label: 'Shared',
        count: views.filter((v) => v.sharing.visibility === 'link').length,
      },
    ];
  });
  protected readonly mobileViews = computed(() => {
    const me = this.store.me()?.id;
    switch (this.mobileScope()) {
      case 'workspace':
        return this.views().filter((v) => v.sharing.visibility === 'workspace');
      case 'shared':
        return this.views().filter((v) => v.sharing.visibility === 'link');
      default:
        return this.views().filter((v) => v.ownerId === me && v.sharing.visibility === 'private');
    }
  });
  protected readonly description = computed(() => {
    const n = this.views().length;
    return n === 1 ? '1 saved view' : `${n} saved views`;
  });

  protected layoutIcon(v: SavedView) {
    return v.layout === 'board' ? this.boardIcon : v.layout === 'timeline' ? this.timelineIcon : this.listIcon;
  }
  protected layoutLabel(v: SavedView): string {
    return v.layout === 'board' ? 'Board' : v.layout === 'timeline' ? 'Timeline' : 'List';
  }
  protected entityIcon(v: SavedView) {
    return ENTITY_ICON[v.entity];
  }
  protected entityLabel(v: SavedView): string {
    return ENTITY_LABEL[v.entity];
  }
  protected ownerName(v: SavedView): string {
    return this.store.getUser(v.ownerId)?.name ?? 'Unknown';
  }
  protected summary(v: SavedView): string {
    return describeFilters(this.store, v);
  }

  protected viewCount(v: SavedView): number {
    if (v.entity === 'issue') {
      return queryItems('issue', this.store.issues(), { filters: v.filters }).length;
    }
    return queryItems('project', this.store.projects(), { filters: v.filters }).length;
  }

  protected create(): void {
    this.ui.openCreate('view');
  }
}
