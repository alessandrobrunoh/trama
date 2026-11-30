// The docs of the project being looked at: the summaries for the list and the tab count, and the doc open in
// the reader with its revisions. Loaded on demand, one project at a time; a change from someone else (an agent
// pushing from its thread, another tab) arrives as a live event and is read again.
import { Injectable, computed, inject, signal } from '@angular/core';
import { filter } from 'rxjs';
import { ApiClient } from '../../../core/api/api-client';
import { ApiError } from '../../../core/api/api-error';
import type {
  CreateProjectDocInput,
  ID,
  ProjectDoc,
  ProjectDocRevision,
  ProjectDocSummary,
  UpdateProjectDocInput,
} from '../../../core/contracts/domain';
import { PROJECT_DOC_TITLE_TAKEN } from '../../../core/contracts/domain';
import { Notifier } from '../../../core/notify/notifier';
import { TramaStore } from '../../../core/stores/trama.store';
import { LiveSync } from '../../../core/sync/live-sync.service';

/** Why a save failed, for the editor to show beside the field at fault. */
export type DocSaveError = { kind: 'title_taken' } | { kind: 'other' };

@Injectable({ providedIn: 'root' })
export class ProjectDocsStore {
  private readonly api = inject(ApiClient);
  private readonly trama = inject(TramaStore);
  private readonly notifier = inject(Notifier);
  private readonly live = inject(LiveSync);

  /** The project the docs belong to. */
  readonly projectId = signal<ID | null>(null);
  /** Summaries, the last updated first. */
  readonly docs = signal<readonly ProjectDocSummary[]>([]);
  readonly loading = signal(false);
  /** The list could not be read (no access, older server): the tab says so and stays usable. */
  readonly failed = signal(false);

  /** The doc open in the reader, with its body. */
  readonly doc = signal<ProjectDoc | null>(null);
  /** Revisions of the open doc, newest first. */
  readonly revisions = signal<readonly ProjectDocRevision[]>([]);
  /** The open doc could not be read: deleted, or never existed. */
  readonly missing = signal(false);
  /** "Edit as text" from the list: the reader opens the editor once this doc is loaded. */
  readonly editOnOpen = signal<ID | null>(null);

  readonly count = computed(() => this.docs().length);

  constructor() {
    this.live.events$.pipe(filter((e) => e.entity === 'project_doc')).subscribe((e) => {
      const projectId = this.projectId();
      if (!projectId) return;
      void this.load(projectId);
      const open = this.doc();
      if (open?.id !== e.id) return;
      if (e.type === 'deleted') {
        this.doc.set(null);
        this.revisions.set([]);
        this.missing.set(true);
      } else void this.open(projectId, open.id);
    });
  }

  /** Loads (or reloads) the summaries of a project; another project's docs are dropped first. */
  async load(projectId: ID): Promise<void> {
    const slug = this.trama.slug();
    if (!slug) return;
    this.switchTo(projectId);
    this.loading.set(true);
    this.failed.set(false);
    try {
      const list = await this.api.projectDocs.list(slug, projectId, { quiet: true });
      if (this.current(projectId, slug)) this.docs.set(sortRecent(list));
    } catch {
      if (this.projectId() === projectId) this.failed.set(true);
    } finally {
      if (this.projectId() === projectId) this.loading.set(false);
    }
  }

  /** Opens a doc in the reader: its body and its revisions. */
  async open(projectId: ID, docId: ID): Promise<void> {
    const slug = this.trama.slug();
    if (!slug) return;
    this.switchTo(projectId);
    if (this.doc()?.id !== docId) {
      this.doc.set(null);
      this.revisions.set([]);
    }
    this.missing.set(false);
    try {
      const [doc, revisions] = await Promise.all([
        this.api.projectDocs.get(slug, projectId, docId, { quiet: true }),
        this.api.projectDocs.revisions(slug, projectId, docId, { quiet: true }),
      ]);
      if (!this.current(projectId, slug)) return;
      this.doc.set(doc);
      this.revisions.set(revisions);
    } catch {
      if (this.projectId() === projectId) this.missing.set(true);
    }
  }

  /** Closes the reader. */
  close(): void {
    this.doc.set(null);
    this.revisions.set([]);
    this.missing.set(false);
  }

  /** Creates a doc; the new doc, or why it failed. */
  async create(projectId: ID, input: CreateProjectDocInput): Promise<ProjectDoc | DocSaveError> {
    const result = await this.save('create the doc', (slug) =>
      this.api.projectDocs.create(slug, projectId, input),
    );
    if ('id' in result) this.merge(projectId, result);
    return result;
  }

  /** Saves a doc: a new title or text is a new revision. */
  async edit(projectId: ID, docId: ID, input: UpdateProjectDocInput): Promise<ProjectDoc | DocSaveError> {
    const result = await this.save('save the doc', (slug) =>
      this.api.projectDocs.update(slug, projectId, docId, input),
    );
    if ('id' in result) {
      this.merge(projectId, result);
      if (this.doc()?.id === docId) void this.open(projectId, docId);
    }
    return result;
  }

  async remove(projectId: ID, docId: ID): Promise<boolean> {
    const slug = this.trama.slug();
    if (!slug) return false;
    try {
      await this.api.projectDocs.remove(slug, projectId, docId);
      if (this.projectId() === projectId) this.docs.update((list) => list.filter((d) => d.id !== docId));
      if (this.doc()?.id === docId) this.close();
      return true;
    } catch (e) {
      const err = ApiError.from(e);
      if (!err.isForbidden) this.notifier.error('Could not delete the doc', { description: err.message });
      return false;
    }
  }

  private switchTo(projectId: ID): void {
    if (this.projectId() === projectId) return;
    this.projectId.set(projectId);
    this.docs.set([]);
    this.close();
  }

  private current(projectId: ID, slug: string): boolean {
    return this.projectId() === projectId && this.trama.slug() === slug;
  }

  private merge(projectId: ID, doc: ProjectDoc): void {
    if (this.projectId() !== projectId) return;
    const { body: _body, ...summary } = doc;
    this.docs.update((list) => sortRecent([summary, ...list.filter((d) => d.id !== doc.id)]));
  }

  private async save(
    label: string,
    call: (slug: string) => Promise<ProjectDoc>,
  ): Promise<ProjectDoc | DocSaveError> {
    const slug = this.trama.slug();
    if (!slug) return { kind: 'other' };
    try {
      return await call(slug);
    } catch (e) {
      const err = ApiError.from(e);
      if (err.code === PROJECT_DOC_TITLE_TAKEN) return { kind: 'title_taken' };
      // a 403 already shows the generic "no permission" toast
      if (!err.isForbidden) this.notifier.error(`Could not ${label}`, { description: err.message });
      return { kind: 'other' };
    }
  }
}

const sortRecent = (list: readonly ProjectDocSummary[]): ProjectDocSummary[] =>
  [...list].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
