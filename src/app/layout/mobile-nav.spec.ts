import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { vi } from 'vitest';
import { NotificationsStore } from '../core/stores/notifications.store';
import { SessionStore } from '../core/session/session.store';
import { TramaStore } from '../core/stores/trama.store';
import { UiStore } from '../core/stores/ui.store';
import { MobileNav } from './mobile-nav';

describe('mobile navigation', () => {
  const guest = signal(false);
  const sidebar = signal(false);
  const ui = {
    mobileSidebarOpen: sidebar,
    setMobileSidebar: (open: boolean) => sidebar.set(open),
    openModal: vi.fn(),
    openCreate: vi.fn(),
  };
  const session = { switchWorkspace: vi.fn() };
  const router = { navigate: vi.fn() };
  let nav: MobileNav;

  beforeEach(() => {
    guest.set(false);
    sidebar.set(false);
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: TramaStore,
          useValue: { slug: signal('acme'), isGuest: guest, attentionCount: signal(2) },
        },
        { provide: NotificationsStore, useValue: { updatesUnread: signal(1) } },
        { provide: SessionStore, useValue: session },
        { provide: UiStore, useValue: ui },
        { provide: Router, useValue: router },
      ],
    });
    nav = TestBed.runInInjectionContext(() => new MobileNav());
  });

  it('keeps the designed tabs and sums the inbox badge', () => {
    expect(nav['firstTabs'].map((tab) => tab.segment)).toEqual(['overview', 'tasks']);
    expect(nav['inbox']()).toBe(3);
  });

  it('filters guest destinations and retains search access', () => {
    guest.set(true);
    expect(nav['menuItems']().map((item) => item.segment)).not.toContain('assistant');
    nav['openSearch']();
    expect(ui.openModal).toHaveBeenCalledWith('search');
  });

  it('opens the existing task composer and navigates to Ask', () => {
    nav['openCreate']();
    expect(nav['createOpen']()).toBe(true);
    nav['newTask']();
    expect(nav['createOpen']()).toBe(false);
    expect(ui.openCreate).toHaveBeenCalledWith('issue');
    nav['go']('assistant');
    expect(router.navigate).toHaveBeenCalledWith(['/', 'acme', 'assistant']);
  });

  it('switches workspaces only when needed', () => {
    sidebar.set(true);
    nav['switchTo']('acme');
    expect(sidebar()).toBe(false);
    expect(session.switchWorkspace).not.toHaveBeenCalled();
    nav['switchTo']('other');
    expect(session.switchWorkspace).toHaveBeenCalledWith('other');
  });
});
