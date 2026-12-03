import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import {
  LucideBox,
  LucideDynamicIcon,
  LucideExternalLink,
  LucidePin,
  LucidePinOff,
  LucidePlus,
  LucideSearch,
  LucideX,
} from '@lucide/angular';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmContextMenuImports } from '@spartan-ng/helm/context-menu';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { FavoritesStore, TramaStore, UiStore, Viewport, statusTypeOf } from '../../core';
import { ListStateStore } from '../../core/stores/list-state.store';
import { SharedProjectsStore } from '../../core/stores/shared-projects.store';
import { TopBarActions } from '../../layout/page-chrome';
import { ActorAvatar } from '../../shared/actor-avatar';
import { EmptyState } from '../../shared/empty-state';
import { Kbd } from '../../shared/kbd';
import { PageHeader } from '../../shared/page-header';
import { FullDatePipe } from '../../shared/pipes';
import { milestoneStats, usesPoints } from '../milestones/milestone-model';
import { Picker, type PickOption } from '../../shared/picker';
import { V3Priority } from '../../shared/v3';
import { ProjectGlyph } from './project-glyph';
import { tasksQuery } from './project-tasks-link';
import { isClosed, isOverdue, projectStatusOptions, sharedProjectsShown } from './project-model';
import { LabelPicker } from '../../shared/label-picker';
import { LabelChips } from '../../shared/label-chip';
import { SearchInput } from '../../shared/search-input';

/**
 * `/:workspace/projects`: the projects as the Tasks list draws its tasks (v3 "04 · Tasks"): a filter bar, a band
 * per project status and one hairline row per project (priority, tag, name and summary, labels, progress, lead,
 * target date). Projects other workspaces share with the person follow in a "Shared with me" band, marked with the
 * workspace they come from; an Owner filter separates them from the workspace's own.
 */
@Component({
  selector: 'app-project-list-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    SearchInput,
    LabelPicker,
    LabelChips,
    RouterLink,
    HlmButtonImports,
    HlmContextMenuImports,
    HlmDropdownMenuImports,
    LucideDynamicIcon,
    PageHeader,
    Picker,
    Kbd,
    EmptyState,
    TopBarActions,
    ActorAvatar,
    FullDatePipe,
    ProjectGlyph,
    V3Priority,
  ],
  host: { class: 'flex h-full min-h-0 flex-col' },
  template: `
    <!-- Right-click menu of a project row -->
    <ng-template #projectMenu let-p>
      @let isPinned = pins.has('project', p.id);
      <hlm-dropdown-menu class="w-56">
        <hlm-dropdown-menu-group>
          <button hlmDropdownMenuItem (triggered)="open(p.id)">
            <svg [lucideIcon]="openIcon" [size]="14"></svg> Open
          </button>
          <button hlmDropdownMenuItem (triggered)="pins.toggle('project', p.id)">
            <svg [lucideIcon]="isPinned ? unpinIcon : pinIcon" [size]="14"></svg>
            {{ isPinned ? 'Unpin from sidebar' : 'Pin to sidebar' }}
          </button>
        </hlm-dropdown-menu-group>
      </hlm-dropdown-menu>
    </ng-template>

    <ng-template appTopBarActions>
      @if (canManage()) {
        <button hlmBtn (click)="create()">
          New project <app-kbd keys="c" class="max-sm:hidden" />
        </button>
      }
    </ng-template>

    <app-page-header class="hidden md:block" title="Projects" [description]="description()" />

    <main class="flex flex-col gap-3 px-4 pt-3 pb-2 md:hidden">
      <header class="flex items-end gap-3">
        <div class="min-w-0 flex-1">
          <p class="font-mono text-[10px] leading-4 text-faint uppercase">
            {{ store.workspace()?.name }} · {{ total() }} projects
          </p>
          <h1 class="font-title text-[24px] leading-7 text-foreground">Projects</h1>
        </div>
        @if (canManage()) {
          <button
            type="button"
            class="grid size-11 shrink-0 place-items-center border border-border text-foreground"
            aria-label="Create project"
            (click)="create()"
          >
            <svg [lucideIcon]="plus" [size]="20" aria-hidden="true"></svg>
          </button>
        }
      </header>
      <div class="-mx-1 flex min-w-0 items-center gap-2 overflow-x-auto px-1" role="group" aria-label="Project status">
        @for (tab of mobileStatusTabs(); track tab.id) {
          <button
            type="button"
            class="min-h-9 shrink-0 border px-3 font-mono text-[11px]"
            [class]="mobileStatus() === tab.id ? 'border-border-strong bg-hover text-foreground' : 'border-border text-muted-foreground'"
            [attr.aria-pressed]="mobileStatus() === tab.id"
            (click)="mobileStatus.set(tab.id)"
          >
            {{ tab.label }} {{ tab.count }}
          </button>
        }
        <button
          type="button"
          class="grid size-9 shrink-0 place-items-center border border-border text-muted-foreground"
          [attr.aria-label]="mobileSearchOpen() ? 'Close project search' : 'Search projects'"
          (click)="mobileSearchOpen.set(!mobileSearchOpen())"
        >
          <svg [lucideIcon]="mobileSearchOpen() ? xIcon : searchIcon" [size]="15" aria-hidden="true"></svg>
        </button>
      </div>
      @if (mobileSearchOpen()) {
        <app-search-input noun="projects" [(value)]="search" />
      }
    </main>

    <div class="border-border flex min-h-[41.5px] flex-wrap items-center gap-x-2.5 gap-y-2 border-b px-3 py-2.5 sm:px-5 max-md:hidden">
      <app-search-input noun="projects" [(value)]="search" />
      <div
        class="scrollbar-none scroll-fade-x flex min-w-0 flex-1 items-center gap-2.5 overflow-x-auto overscroll-x-contain py-1 max-sm:basis-full"
      >
        <app-picker
          variant="chip"
          label="Status"
          [multiple]="true"
          [searchable]="false"
          [options]="statuses"
          [value]="statusFilter()"
          (valueChange)="statusFilter.set($event)"
        />
        <app-label-picker
          variant="chip"
          label="Label"
          scope="project"
          [creatable]="false"
          [manageLink]="false"
          [value]="labelFilter()"
          (valueChange)="labelFilter.set($event)"
        />
        @if (sharedHere().length || ownerFilter().length) {
          <app-picker
            variant="chip"
            label="Owner"
            [multiple]="true"
            [searchable]="false"
            [options]="ownerOptions"
            [value]="ownerFilter()"
            (valueChange)="ownerFilter.set($event)"
          />
        }
        @if (hasFilters()) {
          <button
            hlmBtn
            variant="ghost"
            size="sm"
            class="h-7 shrink-0 gap-1 px-2"
            (click)="clearFilters()"
          >
            <svg [lucideIcon]="xIcon" [size]="12"></svg>Clear
          </button>
        }
      </div>
      <span class="text-faint ml-auto font-mono text-[11px] max-lg:hidden">Group: status · Sort: name</span>
    </div>

    @if (total() === 0) {
      <app-empty-state
        [icon]="boxIcon"
        title="No projects yet"
        description="A project groups planned tasks and milestones."
      >
        @if (canManage()) {
          <button hlmBtn size="sm" (click)="create()">
            <svg [lucideIcon]="plus" [size]="14"></svg>New project
          </button>
        }
      </app-empty-state>
    } @else if (rows().length === 0 && sharedRows().length === 0) {
      <app-empty-state
        [icon]="searchIcon"
        title="No projects match"
        description="Try another name, status or repository."
      >
        <button hlmBtn size="sm" variant="outline" (click)="clearFilters()">Clear filters</button>
      </app-empty-state>
    } @else {
      <div class="min-h-0 flex-1 overflow-y-auto pb-4" role="list">
        @for (g of groups(); track g.id) {
          <section [attr.aria-label]="g.label">
            <h2 class="bg-card border-border flex h-[30.5px] items-center gap-2.5 border-b px-4 font-normal max-md:hidden">
              <span class="size-2 shrink-0" [style.background]="g.color" aria-hidden="true"></span>
              <span class="text-foreground font-mono text-[11.5px] leading-[14px]">{{ g.label }}</span>
              <span class="text-faint font-mono text-[11px] leading-[14px] tabular-nums">{{ g.rows.length }}</span>
            </h2>
            @for (row of g.rows; track row.project.id) {
              @let p = row.project;
              <a
                [routerLink]="['/', slug(), 'projects', p.id]"
                [hlmContextMenuTrigger]="projectMenu"
                [hlmContextMenuTriggerData]="{ $implicit: p }"
                [attr.data-row-id]="p.id"
                role="listitem"
                class="border-border focus-visible:ring-ring flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 outline-none focus-visible:ring-1 focus-visible:ring-inset md:min-h-[39.5px] md:flex-nowrap md:py-0"
                [class]="ui.focusedRowId() === p.id ? 'bg-selected' : 'hover:bg-hover'"
              >
                @if (viewport.isMobile()) {
                  <span class="flex min-w-0 flex-1 flex-col gap-2 py-0.5">
                    <span class="flex min-w-0 items-center gap-2">
                      <app-project-glyph [project]="p" [size]="12" />
                      <span class="min-w-0 flex-1 truncate text-[15px] font-medium leading-5 text-foreground">{{ p.name }}</span>
                      <span
                        class="size-1.5 shrink-0 rounded-full"
                        [class]="row.health === 'at_risk' || row.health === 'off_track' ? 'bg-yellow' : row.health === 'on_track' ? 'bg-green' : 'bg-faint'"
                        aria-hidden="true"
                      ></span>
                      <span class="shrink-0 font-mono text-[9px] text-muted-foreground">{{ row.healthLabel }}</span>
                    </span>
                    <span class="h-[3px] w-full bg-border" aria-hidden="true">
                      <span class="block h-full bg-foreground" [style.width.%]="row.percent"></span>
                    </span>
                    <span class="flex min-w-0 items-center gap-2 font-mono text-[9.5px] leading-4 text-faint">
                      <span class="min-w-0 flex-1 truncate">{{ row.taskCount }} tasks{{ p.summary ? ' · ' + p.summary : '' }}</span>
                      @if (p.targetDate) {
                        <span class="shrink-0">{{ p.targetDate | fullDate }}</span>
                      }
                      @if (p.leadId) {
                        <app-actor-avatar [actor]="{ type: 'user', id: p.leadId }" [size]="18" />
                      }
                    </span>
                  </span>
                } @else {
                <v3-priority class="w-[84px] shrink-0 max-md:w-auto" [priority]="p.priority" />
                <span class="text-faint w-14 shrink-0 font-mono text-[11px] leading-[14px] max-sm:hidden">{{ p.key }}</span>
                <span class="flex min-w-0 flex-1 items-center gap-2.5">
                  <app-project-glyph [project]="p" [size]="14" />
                  <span class="text-foreground max-w-[16rem] min-w-0 shrink-0 truncate text-[13.5px] leading-4">{{ p.name }}</span>
                  @if (p.summary) {
                    <span class="text-muted-foreground min-w-0 flex-1 truncate text-xs max-lg:hidden">{{ p.summary }}</span>
                  }
                  @if (p.labels.length) {
                    <app-label-chips class="shrink-0 max-xl:hidden" [ids]="p.labels" [max]="2" />
                  }
                </span>
                <span
                  class="flex items-center gap-3 max-md:basis-full max-md:flex-wrap max-md:gap-x-4 max-md:gap-y-1 max-md:pl-[26px] md:contents"
                >
                  <span
                    class="hover:bg-hover -my-1 flex w-28 shrink-0 items-center gap-2 py-1 max-md:w-auto"
                    role="link"
                    title="Open the tasks of this project"
                    [attr.aria-label]="row.percent + '% complete, open the tasks'"
                    (click)="openTasks($event, p.id)"
                  >
                    <span class="bg-line h-1 w-14" aria-hidden="true">
                      <span class="bg-status-done block h-full" [style.width.%]="row.percent"></span>
                    </span>
                    <span class="text-muted-foreground font-mono text-[11px] leading-[14px] tabular-nums">{{ row.percent }}%</span>
                  </span>
                  <span class="flex w-[22px] shrink-0 items-center justify-center max-md:w-auto" [attr.title]="row.lead ?? null">
                    @if (p.leadId) {
                      <app-actor-avatar [actor]="{ type: 'user', id: p.leadId }" [size]="22" />
                    } @else {
                      <span class="text-faint font-mono text-[11px]">—</span>
                    }
                  </span>
                  <span
                    class="w-[92px] shrink-0 text-right font-mono text-[11px] leading-[14px] whitespace-nowrap max-md:hidden"
                    [class]="row.overdue ? 'text-red' : 'text-muted-foreground'"
                  >
                    {{ p.targetDate ? (p.targetDate | fullDate) : '—' }}
                  </span>
                </span>
                }
              </a>
            }
          </section>
        }
        @if (sharedRows().length) {
          <!-- Another workspace's statuses and labels mean nothing here: one band, no status or progress -->
          <section aria-label="Shared with me">
            <h2 class="bg-card border-border flex h-[30.5px] items-center gap-2.5 border-b px-4 font-normal">
              <span class="border-muted-foreground size-2 shrink-0 border" aria-hidden="true"></span>
              <span class="text-foreground font-mono text-[11.5px] leading-[14px]">Shared with me</span>
              <span class="text-faint font-mono text-[11px] leading-[14px] tabular-nums">{{ sharedRows().length }}</span>
            </h2>
            @for (s of sharedRows(); track s.id) {
              <a
                [routerLink]="['/', s.workspace.slug, 'projects', s.id]"
                [attr.data-row-id]="'shared:' + s.id"
                role="listitem"
                [attr.title]="s.name + ' · shared from ' + s.workspace.name"
                class="border-border focus-visible:ring-ring flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 outline-none focus-visible:ring-1 focus-visible:ring-inset md:min-h-[39.5px] md:flex-nowrap md:py-0"
                [class]="ui.focusedRowId() === 'shared:' + s.id ? 'bg-selected' : 'hover:bg-hover'"
              >
                <span class="text-faint w-[84px] shrink-0 font-mono text-[11px] leading-[14px] max-md:w-auto">shared</span>
                <span class="text-faint w-14 shrink-0 font-mono text-[11px] leading-[14px] max-sm:hidden">{{ s.key }}</span>
                <span class="flex min-w-0 flex-1 items-center gap-2.5">
                  <app-project-glyph [project]="s" [size]="14" />
                  <span class="text-foreground max-w-[16rem] min-w-0 shrink-0 truncate text-[13.5px] leading-4">{{ s.name }}</span>
                  <span class="text-muted-foreground min-w-0 flex-1 truncate text-xs">from {{ s.workspace.name }}</span>
                </span>
              </a>
            }
          </section>
        }
      </div>
    }
  `,
})
export class ProjectListPage {
  /** From the parent `:workspaceSlug` route segment. */
  readonly workspaceSlug = input<string>();

  protected readonly store = inject(TramaStore);
  private readonly shared = inject(SharedProjectsStore);
  private readonly listState = inject(ListStateStore);
  private readonly router = inject(Router);
  protected readonly ui = inject(UiStore);

  protected readonly plus = LucidePlus;
  protected readonly searchIcon = LucideSearch;
  protected readonly xIcon = LucideX;
  protected readonly boxIcon = LucideBox;
  protected readonly openIcon = LucideExternalLink;
  protected readonly pinIcon = LucidePin;
  protected readonly unpinIcon = LucidePinOff;
  protected readonly pins = inject(FavoritesStore);
  protected readonly viewport = inject(Viewport);
  protected readonly mobileStatus = signal<'active' | 'paused' | 'done'>('active');
  protected readonly mobileSearchOpen = signal(false);
  protected readonly mobileStatusTabs = computed(() => {
    const entries = this.store.settings().statuses.project;
    const classify = (status: string) => {
      const type = statusTypeOf(entries, status) ?? status;
      return type === 'paused'
        ? 'paused'
        : type === 'completed' || type === 'canceled'
          ? 'done'
          : 'active';
    };
    const projects = this.store.projects();
    return [
      { id: 'active' as const, label: 'Active', count: projects.filter((p) => classify(p.status) === 'active').length },
      { id: 'paused' as const, label: 'Paused', count: projects.filter((p) => classify(p.status) === 'paused').length },
      { id: 'done' as const, label: 'Done', count: projects.filter((p) => classify(p.status) === 'done').length },
    ];
  });
  protected get statuses() {
    return projectStatusOptions(this.store.settings().statuses.project);
  }

  // Filters survive navigation inside the app (see ListStateStore).
  protected readonly search = this.listState.remember('projects.search', '');
  protected readonly statusFilter = this.listState.remember<string[]>('projects.status', []);
  protected readonly labelFilter = this.listState.remember<string[]>('projects.labels', []);
  /** `own`, `shared` or both; empty shows both. */
  protected readonly ownerFilter = this.listState.remember<string[]>('projects.owner', []);
  protected readonly ownerOptions: PickOption[] = [
    { value: 'own', label: 'This workspace' },
    { value: 'shared', label: 'Shared with me' },
  ];

  protected readonly slug = computed(() => this.store.slug() ?? this.workspaceSlug() ?? '');
  protected readonly canManage = computed(() => this.store.allowed('manageProjects'));

  /** Projects other workspaces share with the person that they chose to see here. */
  protected readonly sharedHere = computed(() =>
    sharedProjectsShown(this.shared.items(), this.store.workspace()?.id),
  );

  protected readonly total = computed(() => this.store.projects().length + this.sharedHere().length);
  protected readonly hasFilters = computed(
    () =>
      !!this.search().trim() ||
      this.statusFilter().length > 0 ||
      this.labelFilter().length > 0 ||
      this.ownerFilter().length > 0,
  );

  /** Whether the Owner filter lets `owner` through. */
  private shows(owner: 'own' | 'shared'): boolean {
    const chosen = this.ownerFilter();
    return !chosen.length || chosen.includes(owner);
  }

  protected readonly sharedRows = computed(() => {
    if (!this.shows('shared')) return [];
    // Statuses and labels come from each workspace's own catalog, so a shared project matches neither filter.
    if (this.statusFilter().length || this.labelFilter().length) return [];
    const q = this.search().trim().toLowerCase();
    return this.sharedHere()
      .filter((p) => !q || `${p.name} ${p.key} ${p.workspace.name}`.toLowerCase().includes(q))
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  protected readonly rows = computed(() => {
    if (!this.shows('own')) return [];
    const q = this.search().trim().toLowerCase();
    const statuses = new Set(this.statusFilter());
    const labels = this.labelFilter();
    const users = this.store.userById();
    const projectStatuses = this.store.settings().statuses.project;
    return this.store
      .projects()
      .filter((p) => {
        if (statuses.size && !statuses.has(p.status)) return false;
        if (this.viewport.isMobile()) {
          const type = statusTypeOf(projectStatuses, p.status) ?? p.status;
          const view = this.mobileStatus();
          if (view === 'active' && ['paused', 'completed', 'canceled'].includes(type)) return false;
          if (view === 'paused' && type !== 'paused') return false;
          if (view === 'done' && type !== 'completed' && type !== 'canceled') return false;
        }
        if (labels.length && !labels.some((id) => p.labels.includes(id))) return false;
        return !q || `${p.name} ${p.summary ?? ''} ${p.repository ?? ''}`.toLowerCase().includes(q);
      })
      .slice()
      .sort((a, b) => {
        return Number(isClosed(a, projectStatuses)) - Number(isClosed(b, projectStatuses)) || a.name.localeCompare(b.name);
      })
      .map((project) => {
        const issues = this.store.issuesByProject().get(project.id) ?? [];
        const stats = milestoneStats(issues, usesPoints(issues, this.store.estimateScale()));
        const overdue = isOverdue(project);
        const health = project.health ?? (overdue ? 'at_risk' : project.targetDate ? 'on_track' : null);
        return {
          project,
          lead: project.leadId ? users.get(project.leadId)?.name : undefined,
          overdue,
          percent: stats.percent,
          taskCount: issues.length,
          health,
          healthLabel: health === 'at_risk' ? 'at risk' : health === 'off_track' ? 'off track' : health === 'on_track' ? 'on track' : 'no target',
        };
      });
  });

  /** Rows under a band per project status, in the workspace's status order. */
  protected readonly groups = computed(() => {
    const rows = this.rows();
    return this.store
      .settings()
      .statuses.project.map((entry) => ({
        id: entry.id,
        label: entry.name,
        color: entry.color,
        rows: rows.filter((r) => r.project.status === entry.id),
      }))
      .filter((g) => g.rows.length > 0);
  });

  protected readonly description = computed(() => {
    const n = this.total();
    const noun = n === 1 ? 'project' : 'projects';
    if (this.hasFilters()) return `${this.rows().length + this.sharedRows().length} of ${n} ${noun}`;
    const shared = this.sharedHere().length;
    return shared ? `${n} ${noun} · ${shared} shared` : `${n} ${noun}`;
  });

  /** The progress of a row opens that project's Tasks tab instead of the row's own link. */
  protected openTasks(e: Event, projectId: string): void {
    e.preventDefault();
    e.stopPropagation();
    void this.router.navigate(['/', this.slug(), 'projects', projectId], { queryParams: tasksQuery() });
  }

  protected open(projectId: string): void {
    void this.router.navigate(['/', this.slug(), 'projects', projectId]);
  }

  protected create(): void {
    this.ui.openCreate('project');
  }

  protected clearFilters(): void {
    this.search.set('');
    this.statusFilter.set([]);
    this.labelFilter.set([]);
    this.ownerFilter.set([]);
  }
}
