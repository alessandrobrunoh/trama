// Write a doc by hand, or edit one as text ("New doc" and "Edit as text" on the Docs tab): the title, the
// markdown, the link to where it was discussed and, when editing, a note on what changed. A new title or text
// publishes a new revision; the source alone changes in place. Bind `open`; pass `editing` to change a doc.
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmKbd } from '@spartan-ng/helm/kbd';
import {
  PROJECT_DOC_BODY_MAX,
  PROJECT_DOC_NOTE_MAX,
  PROJECT_DOC_SOURCE_LABEL_MAX,
  PROJECT_DOC_SOURCE_URL_MAX,
  PROJECT_DOC_TITLE_MAX,
  type ProjectDoc,
  type Project,
  type UpdateProjectDocInput,
} from '../../../core/contracts/domain';
import { Kbd } from '../../../shared/kbd';
import { V3_FIELD, V3_TEXTAREA, V3DialogFoot, V3DialogHead, V3Field } from '../../../shared/v3';
import { ProjectDocsStore } from './project-docs.store';

const HTTP_URL = /^https?:\/\/[^\s/?#]+/i;

@Component({
  selector: 'app-project-doc-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmDialogImports, HlmButtonImports, HlmKbd, Kbd, V3DialogHead, V3DialogFoot, V3Field],
  template: `
    <hlm-dialog [state]="open() ? 'open' : 'closed'" (closed)="open.set(false)">
      <hlm-dialog-content
        *hlmDialogPortal="let ctx"
        class="max-h-[92svh] gap-0 overflow-y-auto p-0 sm:w-[720px] sm:max-w-[720px]"
        [showCloseButton]="false"
        (keydown.meta.enter)="submit($event)"
        (keydown.control.enter)="submit($event)"
      >
        <v3-dialog-head [kicker]="editing() ? 'DOC · REV ' + editing()!.revision : 'NEW DOC'" (dismiss)="open.set(false)">
          <h2 hlmDialogTitle>{{ editing() ? 'Edit as text' : 'New doc' }}</h2>
        </v3-dialog-head>
        <p hlmDialogDescription class="sr-only">
          What {{ project().name }} has settled, in markdown. Saving a new title or text publishes a new revision.
        </p>

        <form class="flex flex-col gap-3.5 p-[18px]" novalidate (submit)="submit($event)">
          @if (error(); as e) {
            <p class="text-red font-mono text-[10.5px]" role="alert">{{ e }}</p>
          }

          <v3-field label="TITLE" for="project-doc-title">
            <input
              id="project-doc-title"
              [class]="fieldClass"
              placeholder="Records model"
              autocomplete="off"
              [attr.maxlength]="titleMax"
              [attr.aria-invalid]="titleTaken()"
              [value]="title()"
              (input)="title.set($any($event.target).value); titleTaken.set(false)"
            />
          </v3-field>

          <v3-field label="TEXT · MARKDOWN" for="project-doc-body">
            <textarea
              id="project-doc-body"
              [class]="textareaClass"
              class="h-[320px] font-mono text-[12.5px]"
              rows="16"
              placeholder="## Decision&#10;&#10;What was settled, then why, what changes and what is still open."
              [attr.maxlength]="bodyMax"
              [value]="body()"
              (input)="body.set($any($event.target).value)"
            ></textarea>
          </v3-field>

          <div class="flex gap-3 max-sm:flex-col">
            <v3-field class="flex-1" label="DISCUSSED IN · LINK" for="project-doc-source">
              <input
                id="project-doc-source"
                type="url"
                [class]="fieldClass"
                placeholder="https://…"
                autocomplete="off"
                [attr.maxlength]="sourceUrlMax"
                [attr.aria-invalid]="!sourceOk()"
                [value]="sourceUrl()"
                (input)="sourceUrl.set($any($event.target).value)"
              />
            </v3-field>
            <v3-field class="flex-1" label="SHOWN AS" for="project-doc-source-label">
              <input
                id="project-doc-source-label"
                [class]="fieldClass"
                placeholder="Thread title"
                autocomplete="off"
                [attr.maxlength]="sourceLabelMax"
                [disabled]="!sourceUrl().trim()"
                [value]="sourceLabel()"
                (input)="sourceLabel.set($any($event.target).value)"
              />
            </v3-field>
          </div>

          @if (editing()) {
            <v3-field label="WHAT CHANGED · OPTIONAL" for="project-doc-note">
              <input
                id="project-doc-note"
                [class]="fieldClass"
                placeholder="Add the 409 response"
                autocomplete="off"
                [attr.maxlength]="noteMax"
                [value]="note()"
                (input)="note.set($any($event.target).value)"
              />
            </v3-field>
          }
        </form>

        <v3-dialog-foot [hint]="hint()">
          <button hlmBtn type="button" variant="outline" (click)="open.set(false)">
            Cancel <kbd hlmKbd class="h-4">esc</kbd>
          </button>
          <button hlmBtn type="button" [disabled]="busy() || !valid()" (click)="submit($event)">
            {{ editing() ? 'Save' : 'Create doc' }}
            <app-kbd keys="mod+enter" class="[&_kbd]:h-4" />
          </button>
        </v3-dialog-foot>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class ProjectDocDialog {
  readonly project = input.required<Project>();
  /** The doc being changed; `null` creates a new one. */
  readonly editing = input<ProjectDoc | null>(null);
  readonly open = model(false);
  /** The doc as saved (a new one, or the new revision). */
  readonly saved = output<ProjectDoc>();

  private readonly docs = inject(ProjectDocsStore);

  protected readonly fieldClass = V3_FIELD;
  protected readonly textareaClass = V3_TEXTAREA;
  protected readonly titleMax = PROJECT_DOC_TITLE_MAX;
  protected readonly bodyMax = PROJECT_DOC_BODY_MAX;
  protected readonly noteMax = PROJECT_DOC_NOTE_MAX;
  protected readonly sourceUrlMax = PROJECT_DOC_SOURCE_URL_MAX;
  protected readonly sourceLabelMax = PROJECT_DOC_SOURCE_LABEL_MAX;

  protected readonly title = signal('');
  protected readonly body = signal('');
  protected readonly sourceUrl = signal('');
  protected readonly sourceLabel = signal('');
  protected readonly note = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly titleTaken = signal(false);

  protected readonly sourceOk = computed(() => {
    const url = this.sourceUrl().trim();
    return !url || HTTP_URL.test(url);
  });
  protected readonly valid = computed(
    () =>
      !!this.title().trim() &&
      !!this.body().trim() &&
      this.body().length <= PROJECT_DOC_BODY_MAX &&
      this.sourceOk(),
  );
  protected readonly hint = computed(() => {
    const doc = this.editing();
    const changed = doc && (doc.title !== this.title().trim() || doc.body !== this.body().trim());
    const rev = doc ? (changed ? `saves rev ${doc.revision + 1}` : `rev ${doc.revision}`) : 'rev 1';
    return `${rev} · ${this.body().length} / ${PROJECT_DOC_BODY_MAX}`;
  });

  constructor() {
    // Each time the dialog opens, start from the doc being edited (or empty).
    effect(() => {
      if (!this.open()) return;
      const doc = untracked(() => this.editing());
      untracked(() => {
        this.title.set(doc?.title ?? '');
        this.body.set(doc?.body ?? '');
        this.sourceUrl.set(doc?.sourceUrl ?? '');
        this.sourceLabel.set(doc?.sourceLabel ?? '');
        this.note.set('');
        this.busy.set(false);
        this.error.set('');
        this.titleTaken.set(false);
      });
    });
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy() || !this.valid()) return;
    const project = this.project();
    const doc = this.editing();
    const title = this.title().trim();
    const body = this.body().trim();
    const sourceUrl = this.sourceUrl().trim();
    const sourceLabel = sourceUrl ? this.sourceLabel().trim() : '';
    const note = this.note().trim();
    this.busy.set(true);
    this.error.set('');
    const result = doc
      ? await this.docs.edit(project.id, doc.id, changesOf(doc, { title, body, sourceUrl, sourceLabel, note }))
      : await this.docs.create(project.id, {
          title,
          body,
          ...(sourceUrl ? { sourceUrl } : {}),
          ...(sourceLabel ? { sourceLabel } : {}),
        });
    this.busy.set(false);
    if ('id' in result) {
      this.open.set(false);
      this.saved.emit(result);
    } else if (result.kind === 'title_taken') {
      this.titleTaken.set(true);
      this.error.set(`${project.name} already has a doc called “${title}”.`);
    } else {
      this.error.set(doc ? 'The doc could not be saved.' : 'The doc could not be created.');
    }
  }
}

/** Only what differs from the doc; a cleared link clears the source with it. */
function changesOf(
  doc: ProjectDoc,
  next: { title: string; body: string; sourceUrl: string; sourceLabel: string; note: string },
): UpdateProjectDocInput {
  const patch: UpdateProjectDocInput = {};
  if (next.title !== doc.title) patch.title = next.title;
  if (next.body !== doc.body) patch.body = next.body;
  if (next.sourceUrl !== (doc.sourceUrl ?? '')) {
    patch.sourceUrl = next.sourceUrl || null;
    if (next.sourceUrl) patch.sourceLabel = next.sourceLabel || null;
  } else if (next.sourceUrl && next.sourceLabel !== (doc.sourceLabel ?? '')) {
    patch.sourceLabel = next.sourceLabel || null;
  }
  if (next.note && (patch.title !== undefined || patch.body !== undefined)) patch.note = next.note;
  return patch;
}
