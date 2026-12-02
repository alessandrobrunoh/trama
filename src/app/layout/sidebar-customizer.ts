import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { SIDEBAR_SECTIONS, type ID, type SidebarSection } from '../core/contracts/domain';
import { SidebarPrefsStore } from '../core/stores/sidebar-prefs.store';
import { SIDEBAR_SECTION_LABELS } from '../core/stores/sidebar-prefs.model';
import { SharedProjectsStore } from '../core/stores/shared-projects.store';
import { TramaStore } from '../core/stores/trama.store';
import { UiStore } from '../core/stores/ui.store';
import { CardRow, SettingsCard, SettingsSwitch } from '../features/settings/sections/section-kit';
import { V3DialogHead } from '../shared/v3';
import { GUEST_HIDDEN_SEGMENTS } from './nav';

/** Sections a guest never sees in the sidebar, so there is nothing to hide. */
const GUEST_SECTIONS_OFF: ReadonlySet<SidebarSection> = new Set([
  ...(SIDEBAR_SECTIONS.filter((s) => GUEST_HIDDEN_SEGMENTS.has(s)) as SidebarSection[]),
  'agent',
]);

interface ProjectChoice {
  id: ID;
  name: string;
  /** "shared from acme" for a shared project placed in this workspace. */
  note?: string;
}

/**
 * Which sidebar sections and projects the person sees in this workspace, with a switch each. Saved
 * per person and workspace on the server. Used inline in Settings · Preferences and in the
 * "Customize sidebar" dialog opened from the sidebar.
 */
@Component({
  selector: 'app-sidebar-customizer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SettingsCard, CardRow, SettingsSwitch],
  host: { class: 'flex flex-col gap-3' },
  template: `
    <h4 class="text-faint font-mono text-[10.5px] uppercase">Sections</h4>
    <app-settings-card>
      @for (s of sections(); track s) {
        <app-card-row [label]="labels[s]">
          <app-switch
            [checked]="!prefs.isSectionHidden(s)"
            (checkedChange)="prefs.setSectionHidden(s, !$event)"
            [aria-label]="'Show ' + labels[s] + ' in the sidebar'"
          />
        </app-card-row>
      }
    </app-settings-card>

    <h4 class="text-faint mt-2 font-mono text-[10.5px] uppercase">Projects</h4>
    <app-settings-card>
      @for (p of projects(); track p.id) {
        <app-card-row [label]="p.name" [description]="p.note">
          <app-switch
            [checked]="!prefs.isProjectHidden(p.id)"
            (checkedChange)="prefs.setProjectHidden(p.id, !$event)"
            [aria-label]="'Show ' + p.name + ' in the sidebar'"
          />
        </app-card-row>
      } @empty {
        <p class="text-muted-foreground px-4 py-3.5 text-[12.5px]">No active projects in this workspace.</p>
      }
    </app-settings-card>

    <div class="flex items-center gap-3">
      <p class="text-muted-foreground min-w-0 flex-1 text-[12.5px]">
        Hidden projects stay in search and on the Projects page.
      </p>
      @if (anyHidden()) {
        <button
          type="button"
          class="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 shrink-0 font-mono text-[11px] outline-none focus-visible:ring-2"
          (click)="prefs.showEverything()"
        >
          Show everything
        </button>
      }
    </div>
  `,
})
export class SidebarCustomizer {
  protected readonly prefs = inject(SidebarPrefsStore);
  private readonly store = inject(TramaStore);
  private readonly shared = inject(SharedProjectsStore);

  protected readonly labels = SIDEBAR_SECTION_LABELS;

  protected readonly sections = computed<readonly SidebarSection[]>(() =>
    this.store.isGuest() ? SIDEBAR_SECTIONS.filter((s) => !GUEST_SECTIONS_OFF.has(s)) : SIDEBAR_SECTIONS,
  );

  /** The projects the sidebar can list: own active ones, then the shared ones placed here. */
  protected readonly projects = computed<ProjectChoice[]>(() => [
    ...this.store
      .projects()
      .filter((p) => p.status !== 'completed' && p.status !== 'canceled')
      .map((p) => ({ id: p.id, name: p.name })),
    ...this.shared.placedHere().map((s) => ({ id: s.id, name: s.name, note: 'shared from ' + s.workspace.slug })),
  ]);

  protected readonly anyHidden = computed(
    () => this.prefs.hiddenProjectIds().length > 0 || this.prefs.hiddenSections().length > 0,
  );
}

/** "Customize sidebar…" from the sidebar's right-click menus. */
@Component({
  selector: 'app-sidebar-customize-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmDialogImports, V3DialogHead, SidebarCustomizer],
  template: `
    <hlm-dialog [state]="open() ? 'open' : 'closed'" (closed)="ui.closeModal()">
      <hlm-dialog-content
        *hlmDialogPortal="let ctx"
        class="flex max-h-[85svh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg"
        [showCloseButton]="false"
      >
        <v3-dialog-head kicker="SIDEBAR" (dismiss)="ui.closeModal()">
          <h2 hlmDialogTitle>Customize sidebar</h2>
        </v3-dialog-head>
        <p hlmDialogDescription class="sr-only">
          Choose the sections and projects your sidebar shows in this workspace. Only you see this.
        </p>
        <div class="min-h-0 flex-1 overflow-y-auto px-[18px] py-4">
          <app-sidebar-customizer />
        </div>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class SidebarCustomizeDialog {
  protected readonly ui = inject(UiStore);
  protected readonly open = computed(() => this.ui.modal() === 'customize-sidebar');
}
