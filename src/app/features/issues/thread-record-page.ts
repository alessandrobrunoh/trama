import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideArrowLeft, LucideCopy, LucideDynamicIcon, LucideExternalLink } from '@lucide/angular';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { Clipboard, TramaStore } from '../../core';
import { EmptyState } from '../../shared/empty-state';
import { TaskRecord } from './task-record';

@Component({
  selector: 'app-thread-record-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, HlmButtonImports, LucideDynamicIcon, EmptyState, TaskRecord],
  host: { class: 'flex h-full min-h-0 flex-col' },
  template: `
    @if (issue(); as i) {
      @if (i.threadUrl) {
        <header class="border-border bg-background sticky top-0 z-20 flex min-h-14 shrink-0 items-center gap-3 border-b px-[18px]">
          <a
            [routerLink]="['/', slug(), 'tasks', i.key]"
            class="text-foreground flex min-h-11 shrink-0 items-center gap-1.5"
            [attr.aria-label]="'Back to task ' + i.key"
          >
            <svg [lucideIcon]="backIcon" [size]="20" aria-hidden="true"></svg>
          </a>
          <div class="flex min-w-0 flex-1 flex-col gap-px">
            <span class="text-faint truncate font-mono text-[10px] leading-[13px] uppercase">
              {{ i.key }} · DELTA THREAD
            </span>
            <h1 class="font-title text-foreground truncate text-[22px] leading-6">Thread record</h1>
          </div>
          <button
            type="button"
            class="text-foreground grid size-11 shrink-0 place-items-center"
            aria-label="Copy Delta thread link"
            (click)="copy(i.threadUrl)"
          >
            <svg [lucideIcon]="copyIcon" [size]="18" aria-hidden="true"></svg>
          </button>
        </header>

        <main class="min-h-0 flex-1 overflow-y-auto px-[18px] py-4">
          <app-task-record [issue]="i" [presentation]="'page'" class="gap-0" />
        </main>

        <footer class="border-border bg-card flex shrink-0 flex-col gap-2 border-t px-[18px] pt-3 pb-4">
          <a
            hlmBtn
            variant="outline"
            class="min-h-11 w-full"
            [href]="i.threadUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            Open in Delta web ↗
            <svg [lucideIcon]="externalIcon" [size]="14" aria-hidden="true"></svg>
          </a>
          <p class="text-faint font-mono text-[10px] leading-[14px]">
            Read-only · kept up to date by the agent with trama sync.
          </p>
        </footer>
      } @else {
        <app-empty-state
          title="No Delta thread linked"
          [description]="'No thread is linked to ' + i.key + '. Return to the task to see its details.'"
        >
          <a hlmBtn variant="outline" [routerLink]="['/', slug(), 'tasks', i.key]">Back to task</a>
        </app-empty-state>
      }
    } @else if (store.ready()) {
      <app-empty-state
        title="Task not found"
        [description]="'There is no task ' + (key() ?? '') + '. It may have been deleted, or the link is wrong.'"
      >
        <a hlmBtn variant="outline" [routerLink]="['/', slug(), 'tasks']">Back to tasks</a>
      </app-empty-state>
    }
  `,
})
export class ThreadRecordPage {
  protected readonly store = inject(TramaStore);
  private readonly clipboard = inject(Clipboard);

  readonly key = input<string>();
  protected readonly slug = computed(() => this.store.slug() ?? '');
  protected readonly issue = computed(() => this.store.getIssue(this.key()));
  protected readonly backIcon = LucideArrowLeft;
  protected readonly copyIcon = LucideCopy;
  protected readonly externalIcon = LucideExternalLink;

  protected copy(url: string): void {
    void this.clipboard.copy(url, 'Thread link copied');
  }
}
