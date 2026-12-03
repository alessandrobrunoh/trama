import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideChevronLeft, LucideDynamicIcon, LucideTriangleAlert } from '@lucide/angular';
import { usePageCrumbs } from '../../layout/page-chrome';
import { TramaStore } from '../../core/stores/trama.store';
import { EmptyState } from '../../shared/empty-state';
import { PageHeader } from '../../shared/page-header';
import { AgentsSection } from './sections/agents-section';
import { AiSection } from './sections/ai-section';
import { ApiSection } from './sections/api-section';
import { EstimatesSection } from './sections/estimates-section';
import { ImportSection } from './sections/import-section';
import { IntegrationsSection } from './sections/integrations-section';
import { LabelsSection } from './sections/labels-section';
import { MembersSection } from './sections/members-section';
import { NotificationsSection } from './sections/notifications-section';
import { PersonalIntegrationsSection } from './sections/personal-integrations-section';
import { PreferencesSection } from './sections/preferences-section';
import { ProfileSection } from './sections/profile-section';
import { RolesSection } from './sections/roles-section';
import { ShortcutsSection } from './sections/shortcuts-section';
import { TimeSection } from './sections/time-section';
import { WorkflowSection } from './sections/workflow-section';
import { WorkspaceSection } from './sections/workspace-section';
import { SETTINGS_SECTIONS, resolveSettingsSection, settingsGroupsFor } from './settings-nav';

/**
 * Sections laid out on the wide column of the v4 frames (1072px with its 56px gutters: tables, lists, two
 * columns); the others use the narrow 872px one.
 */
const WIDE = new Set([
  'members',
  'roles',
  'workflow',
  'labels',
  'estimates',
  'agents',
  'import',
  'shortcuts',
  'api',
  'my-integrations',
]);

/**
 * Settings: the section nav lives in the settings sidebar (`SettingsSidebar`, shown by the main sidebar
 * while a settings page is open); this page is the header row plus the section itself. On phones, where
 * the sidebar is a sheet, a strip of section chips sits above the content.
 * Every section is its own component in ./sections.
 */
@Component({
  selector: 'app-settings-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    LucideDynamicIcon,
    PageHeader,
    EmptyState,
    ProfileSection,
    PersonalIntegrationsSection,
    PreferencesSection,
    NotificationsSection,
    ShortcutsSection,
    WorkspaceSection,
    MembersSection,
    RolesSection,
    AgentsSection,
    AiSection,
    ApiSection,
    IntegrationsSection,
    LabelsSection,
    WorkflowSection,
    EstimatesSection,
    TimeSection,
    ImportSection,
  ],
  host: { class: 'flex h-full min-h-0 flex-col' },
  template: `
    @if (sectionId() === 'hub') {
      <app-page-header title="Settings" />
      <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-10">
        @for (g of groups(); track g.title) {
          <section class="pt-5" [attr.aria-label]="g.title">
            <h2 class="text-faint mb-2 px-2 font-mono text-[10px] tracking-wide">{{ g.title }}</h2>
            <div class="bg-card border-border divide-border divide-y border">
              @for (s of g.sections; track s.id) {
                <a class="text-foreground flex min-h-11 items-center gap-3 px-3 text-[14px]" [routerLink]="['/', slug(), 'settings', s.id]">
                  <svg [lucideIcon]="s.icon" [size]="16" class="text-muted-foreground"></svg>
                  <span class="min-w-0 flex-1">{{ s.label }}</span>
                  <svg [lucideIcon]="backIcon" [size]="14" class="text-faint rotate-180"></svg>
                </a>
              }
            </div>
          </section>
        }
      </div>
    } @else {
    <div class="flex min-h-11 items-center gap-2 px-4 md:hidden">
      <a class="text-muted-foreground inline-flex min-h-11 items-center gap-1 text-[13px]" [routerLink]="['/', slug(), 'settings', 'hub']">
        <svg [lucideIcon]="backIcon" [size]="16"></svg> Settings
      </a>
      <span class="text-faint">/</span><span class="text-foreground text-[14px]">{{ current()?.label }}</span>
    </div>
    <div class="hidden md:block"><app-page-header [title]="current()?.label ?? 'Settings'" /></div>
    @if (sectionId() === 'integrations') {
      <!-- master / detail: owns the whole content area -->
      <app-integrations-section class="min-h-0 flex-1" />
    } @else {
      <div class="min-h-0 flex-1 overflow-y-auto">
        <div class="w-full px-5 pt-6 pb-12 sm:px-10 sm:pt-8 sm:pb-14 lg:px-14" [class]="wide() ? 'max-w-[1072px]' : 'max-w-[872px]'">
          @switch (sectionId()) {
            @case ('ai') { <app-ai-section /> }
            @case ('profile') {
              <app-profile-section />
            }
            @case ('my-integrations') {
              <app-personal-integrations-section />
            }
            @case ('notifications') {
              <app-notifications-section />
            }
            @case ('preferences') {
              <app-preferences-section />
            }
            @case ('shortcuts') {
              <app-shortcuts-section />
            }
            @case ('workspace') {
              <app-workspace-section />
            }
            @case ('members') {
              <app-members-section />
            }
            @case ('roles') {
              <app-roles-section />
            }
            @case ('agents') {
              <app-agents-section [agentId]="agent()" />
            }
            @case ('api') {
              <app-api-section [agentId]="agent()" />
            }
            @case ('labels') {
              <app-labels-section />
            }
            @case ('workflow') {
              <app-workflow-section />
            }
            @case ('estimates') {
              <app-estimates-section />
            }
            @case ('time') {
              <app-time-section />
            }
            @case ('import') {
              <app-import-section />
            }
            @default {
              <app-empty-state [icon]="warn" title="Unknown settings section" description="Pick a section from the settings menu." />
            }
          }
        </div>
      </div>
    }
    }
  `,
})
export class SettingsPage {
  /** From the parent `:workspaceSlug` route segment. */
  readonly workspaceSlug = input<string>();
  readonly section = input<string>();
  /** `?agent=<id>`: opens that agent (Agents) or preselects it when creating a token (API & MCP). */
  readonly agent = input<string>();

  private readonly store = inject(TramaStore);

  protected readonly groups = computed(() => settingsGroupsFor(this.store.isGuest()));
  protected readonly warn = LucideTriangleAlert;
  protected readonly backIcon = LucideChevronLeft;
  protected readonly slug = computed(() => this.store.slug() ?? this.workspaceSlug() ?? '');
  protected readonly sectionId = computed(() => resolveSettingsSection(this.section()));
  protected readonly current = computed(() => SETTINGS_SECTIONS.find((s) => s.id === this.sectionId()));
  protected readonly wide = computed(() => WIDE.has(this.sectionId()));

  constructor() {
    // "Settings / Workflow": the parent crumb is plain text, the page is the last one.
    usePageCrumbs(() => [{ label: 'Settings' }, { label: this.current()?.label ?? 'Settings' }]);
  }
}
