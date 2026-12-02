// What the signed-in person hides from their sidebar in the open workspace: projects (own ones, or
// shared ones placed here) and whole sections. Stored on the server per user and workspace, so the
// choice follows the person across browsers and devices. Hiding only shapes the sidebar: search,
// the Projects page and links still reach everything.
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { filter } from 'rxjs';
import { ApiClient } from '../api/api-client';
import { ApiError } from '../api/api-error';
import type { ID, SidebarPreferences, SidebarSection } from '../contracts/domain';
import { Notifier } from '../notify/notifier';
import { LiveSync } from '../sync/live-sync.service';
import { withMember } from './sidebar-prefs.model';
import { TramaStore } from './trama.store';

type Field = 'hiddenProjectIds' | 'hiddenSections';

@Injectable({ providedIn: 'root' })
export class SidebarPrefsStore {
  private readonly api = inject(ApiClient);
  private readonly trama = inject(TramaStore);
  private readonly notifier = inject(Notifier);
  private readonly live = inject(LiveSync);

  readonly hiddenProjectIds = signal<readonly ID[]>([]);
  readonly hiddenSections = signal<readonly SidebarSection[]>([]);

  readonly hiddenProjects = computed<ReadonlySet<ID>>(() => new Set(this.hiddenProjectIds()));
  private readonly hiddenSectionSet = computed<ReadonlySet<string>>(() => new Set(this.hiddenSections()));

  /** Lists changed here and not yet sent; a running save sends them in order. */
  private readonly dirty = new Set<Field>();
  private saving: Promise<void> | null = null;

  constructor() {
    effect(() => {
      const slug = this.trama.slug();
      const ready = this.trama.ready();
      untracked(() => {
        if (slug && ready) void this.load();
        else this.apply({ hiddenProjectIds: [], hiddenSections: [] });
      });
    });
    // Another tab or device of the same person changed it.
    this.live.events$.pipe(filter((e) => e.entity === 'sidebar')).subscribe(() => void this.load());
  }

  isSectionHidden(section: SidebarSection): boolean {
    return this.hiddenSectionSet().has(section);
  }

  isProjectHidden(id: ID): boolean {
    return this.hiddenProjects().has(id);
  }

  setProjectHidden(id: ID, hidden: boolean): void {
    const next = withMember(this.hiddenProjectIds(), id, hidden);
    if (next === this.hiddenProjectIds()) return;
    this.hiddenProjectIds.set(next);
    this.queue('hiddenProjectIds');
  }

  setSectionHidden(section: SidebarSection, hidden: boolean): void {
    const next = withMember(this.hiddenSections(), section, hidden);
    if (next === this.hiddenSections()) return;
    this.hiddenSections.set(next);
    this.queue('hiddenSections');
  }

  /** Bring back every hidden project and section. */
  showEverything(): void {
    if (this.hiddenProjectIds().length) {
      this.hiddenProjectIds.set([]);
      this.queue('hiddenProjectIds');
    }
    if (this.hiddenSections().length) {
      this.hiddenSections.set([]);
      this.queue('hiddenSections');
    }
  }

  async load(): Promise<void> {
    const slug = this.trama.slug();
    if (!slug) return;
    try {
      const saved = await this.api.sidebar.get(slug);
      // A change made meanwhile wins: the save that follows brings the server to it.
      if (this.trama.slug() !== slug || this.saving || this.dirty.size) return;
      this.apply(saved);
    } catch {
      /* the sidebar works without preferences: it shows everything */
    }
  }

  private apply(p: Pick<SidebarPreferences, Field>): void {
    this.hiddenProjectIds.set(p.hiddenProjectIds);
    this.hiddenSections.set(p.hiddenSections);
  }

  /** Records that `field` changed and makes sure the current lists reach the server. */
  private queue(field: Field): void {
    this.dirty.add(field);
    this.saving ??= this.flush().then((ok) => {
      this.saving = null;
      // A failed save leaves the lists as the server has them.
      if (!ok) void this.load();
    });
  }

  /**
   * Sends the changed lists, one request at a time, until nothing is left to send. `false` when a
   * request failed; the changes not sent yet are dropped.
   */
  private async flush(): Promise<boolean> {
    const slug = this.trama.slug();
    while (this.dirty.size) {
      const change: Partial<Pick<SidebarPreferences, Field>> = {};
      if (this.dirty.has('hiddenProjectIds')) change.hiddenProjectIds = [...this.hiddenProjectIds()];
      if (this.dirty.has('hiddenSections')) change.hiddenSections = [...this.hiddenSections()];
      this.dirty.clear();
      if (!slug || this.trama.slug() !== slug) return true;
      try {
        await this.api.sidebar.update(slug, change);
      } catch (e) {
        this.dirty.clear();
        const err = ApiError.from(e);
        if (!err.isForbidden) this.notifier.error('Could not update the sidebar', { description: err.message });
        return false;
      }
    }
    return true;
  }
}
