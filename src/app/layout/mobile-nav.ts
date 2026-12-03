import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import {
  LucideCircleUserRound,
  LucideDynamicIcon,
  LucidePlus,
  LucideSearch,
  LucideSparkles,
  LucideTimer,
  LucideX,
} from '@lucide/angular';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { TramaStore } from '../core/stores/trama.store';
import { NotificationsStore } from '../core/stores/notifications.store';
import { SessionStore } from '../core/session/session.store';
import { UiStore } from '../core/stores/ui.store';
import { LogTimeDialogService } from '../features/timer/log-time-dialog';
import { haptic } from '../core/viewport';
import { ALL_NAV, navForRole } from './nav';

/** Phone navigation; modal surfaces share the app's dialog and focus management. */
@Component({
  selector: 'app-mobile-nav',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RouterLinkActive, LucideDynamicIcon, HlmDialogImports],
  host: { class: 'mobile-nav md:hidden' },
  template: `
    <hlm-dialog [state]="ui.mobileSidebarOpen() ? 'open' : 'closed'" (closed)="closeMenu()">
      <hlm-dialog-content
        *hlmDialogPortal
        data-variant="fullscreen"
        class="mobile-menu-content gap-0 overflow-hidden p-0"
        [showCloseButton]="false"
      >
        <header class="menu-head">
          <div>
            <p class="menu-kicker">{{ slug() }}</p>
            <h2 hlmDialogTitle>Trama</h2>
          </div>
          <button type="button" class="menu-close" aria-label="Close menu" (click)="closeMenu()">
            <svg [lucideIcon]="closeIcon" [size]="20" aria-hidden="true"></svg>
          </button>
        </header>
        <p hlmDialogDescription class="sr-only">Navigate and switch workspaces.</p>
        <nav class="menu-scroll" aria-label="All sections">
          <div class="workspace-list" role="group" aria-label="Workspaces">
            @for (w of session.workspaces(); track w.id) {
              <button
                type="button"
                class="workspace-chip"
                [attr.aria-current]="w.slug === slug() ? 'true' : null"
                (click)="switchTo(w.slug)"
              >
                {{ w.name }}
              </button>
            }
            <a
              class="workspace-chip"
              routerLink="/new-workspace"
              (click)="closeMenu()"
              aria-label="Create workspace"
              >+</a
            >
          </div>
          <button type="button" class="mobile-menu__link" (click)="openSearch()">
            <svg [lucideIcon]="searchIcon" [size]="18" aria-hidden="true"></svg><span>Search</span>
          </button>
          @for (item of menuItems(); track item.segment) {
            <a
              [routerLink]="['/', slug(), item.segment]"
              routerLinkActive="mobile-menu__link--active"
              ariaCurrentWhenActive="page"
              class="mobile-menu__link"
              (click)="closeMenu()"
            >
              <svg [lucideIcon]="item.icon" [size]="18" aria-hidden="true"></svg>
              <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
              @if (item.badge === 'inbox' && inbox(); as n) {
                <span>{{ n > 99 ? '99+' : n }}</span>
              }
            </a>
          }
          <a
            [routerLink]="['/', slug(), 'all-workspaces']"
            class="mobile-menu__link"
            (click)="closeMenu()"
            >All workspaces</a
          >
          <a
            [routerLink]="['/', slug(), 'settings', 'hub']"
            class="mobile-menu__link"
            (click)="closeMenu()"
            >Settings</a
          >
        </nav>
        <footer class="menu-footer">{{ session.user()?.name ?? 'Account' }}</footer>
      </hlm-dialog-content>
    </hlm-dialog>

    <hlm-dialog [state]="createOpen() ? 'open' : 'closed'" (closed)="createOpen.set(false)">
      <hlm-dialog-content *hlmDialogPortal class="create-sheet gap-0 p-0" [showCloseButton]="false">
        <header class="create-head">
          <div>
            <p class="menu-kicker">{{ slug() }}</p>
            <h2 hlmDialogTitle>Create</h2>
          </div>
          <button
            type="button"
            class="menu-close"
            aria-label="Close create menu"
            (click)="createOpen.set(false)"
          >
            <svg [lucideIcon]="closeIcon" [size]="20" aria-hidden="true"></svg>
          </button>
        </header>
        <p hlmDialogDescription class="sr-only">Choose what to create or open.</p>
        <div class="create-actions">
          @if (store.allowed('createIssues')) {
            <button type="button" class="create-primary" (click)="newTask()">
              <svg [lucideIcon]="plusIcon" [size]="20" aria-hidden="true"></svg>
              <span>New task <small>title, project, estimate</small></span>
            </button>
          }
          <div class="create-grid">
            <button type="button" (click)="startTimer()">
              <svg [lucideIcon]="timerIcon" [size]="20" aria-hidden="true"></svg>
              <span>Timer <small>choose a task to track</small></span>
            </button>
            <button type="button" (click)="logTime()">
              <svg [lucideIcon]="timerIcon" [size]="20" aria-hidden="true"></svg>
              <span>Log time <small>add a past session</small></span>
            </button>
            @if (!store.isGuest()) {
              <button type="button" (click)="go('assistant')">
                <svg [lucideIcon]="askIcon" [size]="20" aria-hidden="true"></svg>
                <span>Ask Trama <small>about your records</small></span>
              </button>
            }
          </div>
        </div>
      </hlm-dialog-content>
    </hlm-dialog>
    <nav aria-label="Main navigation" class="mobile-tabbar">
      @for (tab of firstTabs; track tab.segment) {
        <a
          [routerLink]="['/', slug(), tab.segment]"
          routerLinkActive="mobile-tab--active"
          ariaCurrentWhenActive="page"
          class="mobile-tab"
          (click)="tapped()"
        >
          <span class="mobile-tab__icon"
            ><svg [lucideIcon]="tab.icon" [size]="20" aria-hidden="true"></svg
          ></span>
          <span class="mobile-tab__label">{{ tab.label }}</span>
        </a>
      }
      <button
        type="button"
        class="mobile-tab"
        aria-label="Create"
        aria-haspopup="dialog"
        (click)="openCreate()"
      >
        <span class="create-tab-icon"
          ><svg [lucideIcon]="plusIcon" [size]="20" aria-hidden="true"></svg
        ></span>
      </button>
      <a
        [routerLink]="['/', slug(), 'inbox']"
        routerLinkActive="mobile-tab--active"
        ariaCurrentWhenActive="page"
        class="mobile-tab"
        (click)="tapped()"
      >
        <span class="mobile-tab__icon">
          <svg [lucideIcon]="inboxTab.icon" [size]="20" aria-hidden="true"></svg>
          @if (inbox(); as n) {
            <span class="mobile-badge" aria-hidden="true">{{ n > 99 ? '99+' : n }}</span>
          }
        </span>
        <span class="mobile-tab__label">Inbox</span>
        @if (inbox(); as n) {
          <span class="sr-only">, {{ n }} waiting on you</span>
        }
      </a>
      <a
        [routerLink]="['/', slug(), 'settings', 'hub']"
        routerLinkActive="mobile-tab--active"
        ariaCurrentWhenActive="page"
        class="mobile-tab"
        (click)="tapped()"
      >
        <span class="mobile-tab__icon"
          ><svg [lucideIcon]="userIcon" [size]="20" aria-hidden="true"></svg
        ></span>
        <span class="mobile-tab__label">Me</span>
      </a>
    </nav>
  `,
  styles: `
    .menu-head,
    .create-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 18px;
    }
    .menu-head h2,
    .create-head h2 {
      margin: 0;
      font-family: var(--font-serif);
      font-size: 22px;
    }
    .menu-kicker {
      margin: 0 0 2px;
      color: var(--muted-foreground);
      font-size: 10px;
      text-transform: uppercase;
    }
    .menu-close {
      display: grid;
      place-items: center;
      width: 44px;
      height: 44px;
      color: var(--foreground);
    }
    .menu-scroll {
      flex: 1;
      min-height: 0;
      overflow: auto;
      overscroll-behavior: contain;
    }
    .workspace-list {
      display: flex;
      gap: 8px;
      overflow-x: auto;
      padding: 0 18px 12px;
      border-bottom: 1px solid var(--border);
    }
    .workspace-chip {
      flex: none;
      padding: 8px 10px;
      border: 1px solid var(--border);
      font-size: 13px;
    }
    .workspace-chip[aria-current] {
      background: var(--secondary);
      border-color: var(--border-strong);
    }
    .menu-footer {
      padding: 16px 18px max(16px, env(safe-area-inset-bottom));
      border-top: 1px solid var(--border);
    }
    .create-actions {
      padding: 0 18px max(20px, env(safe-area-inset-bottom));
    }
    .create-primary,
    .create-grid button {
      display: flex;
      align-items: center;
      gap: 12px;
      width: 100%;
      min-height: 60px;
      padding: 12px;
      text-align: left;
    }
    .create-primary {
      background: var(--primary);
      color: var(--primary-foreground);
    }
    .create-actions small {
      display: block;
      margin-top: 3px;
      font-size: 10px;
      opacity: 0.75;
    }
    .create-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      margin-top: 10px;
    }
    .create-grid button {
      flex-direction: column;
      align-items: flex-start;
      border: 1px solid var(--border);
    }
    .create-tab-icon {
      display: grid;
      place-items: center;
      width: 40px;
      height: 34px;
      background: var(--primary);
      color: var(--primary-foreground);
    }
    @media (max-width: 639px) {
      .mobile-menu-content {
        display: flex;
        flex-direction: column;
        max-height: 100dvh;
        padding-bottom: env(safe-area-inset-bottom);
      }
      .create-sheet {
        width: min(100vw, 32rem);
        max-width: 100vw;
        max-height: min(92dvh, 42rem);
        overflow-y: auto;
        padding-bottom: env(safe-area-inset-bottom);
        border-radius: 16px 16px 0 0;
        top: auto;
        bottom: 0;
        left: 0;
        transform: none;
      }
    }
  `,
})
export class MobileNav {
  protected readonly ui = inject(UiStore);
  protected readonly session = inject(SessionStore);
  protected readonly store = inject(TramaStore);
  private readonly notifications = inject(NotificationsStore);
  private readonly router = inject(Router);
  private readonly logTimeDialog = inject(LogTimeDialogService);
  protected readonly slug = this.store.slug;
  protected readonly inbox = computed(
    () => this.store.attentionCount() + this.notifications.updatesUnread(),
  );
  protected readonly createOpen = signal(false);
  protected readonly firstTabs = ['overview', 'tasks'].map((segment) =>
    ALL_NAV.find((n) => n.segment === segment)!,
  );
  protected readonly inboxTab = ALL_NAV.find((n) => n.segment === 'inbox')!;
  protected readonly menuItems = computed(() => navForRole(ALL_NAV, this.store.isGuest()));
  protected readonly plusIcon = LucidePlus;
  protected readonly closeIcon = LucideX;
  protected readonly searchIcon = LucideSearch;
  protected readonly timerIcon = LucideTimer;
  protected readonly askIcon = LucideSparkles;
  protected readonly userIcon = LucideCircleUserRound;
  protected tapped(): void {
    haptic('tap');
    this.closeMenu();
  }
  protected closeMenu(): void {
    this.ui.setMobileSidebar(false);
  }
  protected switchTo(next: string): void {
    this.closeMenu();
    if (next !== this.slug()) void this.session.switchWorkspace(next);
  }
  protected openSearch(): void {
    this.ui.openModal('search');
  }
  protected openCreate(): void {
    haptic('tap');
    this.closeMenu();
    this.createOpen.set(true);
  }
  protected newTask(): void {
    this.createOpen.set(false);
    this.ui.openCreate('issue');
  }
  protected go(segment: string): void {
    this.createOpen.set(false);
    void this.router.navigate(['/', this.slug(), segment]);
  }
  protected startTimer(): void {
    this.createOpen.set(false);
    void this.router.navigate(['/', this.slug(), 'timer']);
  }
  protected logTime(): void {
    this.createOpen.set(false);
    this.logTimeDialog.open();
  }
}
