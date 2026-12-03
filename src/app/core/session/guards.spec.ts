import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { vi } from 'vitest';
import { authenticatedRootGuard } from './guards';
import { SessionStore } from './session.store';

describe('authenticated root route', () => {
  const tree = { root: true };
  const session = {
    init: vi.fn<() => Promise<void>>(),
    isAuthenticated: vi.fn<() => boolean>(),
    defaultWorkspaceUrl: vi.fn<() => string>(),
  };
  const router = { parseUrl: vi.fn(() => tree) };

  beforeEach(() => {
    vi.clearAllMocks();
    session.init.mockResolvedValue(undefined);
    session.isAuthenticated.mockReturnValue(false);
    session.defaultWorkspaceUrl.mockReturnValue('/acme/inbox');
    TestBed.configureTestingModule({
      providers: [
        { provide: SessionStore, useValue: session },
        { provide: Router, useValue: router },
      ],
    });
  });

  it('keeps the public landing page for signed-out visitors', async () => {
    await expect(
      TestBed.runInInjectionContext(() => authenticatedRootGuard({} as never, {} as never)),
    ).resolves.toBe(true);
    expect(session.init).toHaveBeenCalledOnce();
    expect(router.parseUrl).not.toHaveBeenCalled();
  });

  it('waits for session restore and sends signed-in users to their default workspace URL', async () => {
    session.isAuthenticated.mockReturnValue(true);
    await expect(
      TestBed.runInInjectionContext(() => authenticatedRootGuard({} as never, {} as never)),
    ).resolves.toBe(tree);
    expect(router.parseUrl).toHaveBeenCalledWith('/acme/inbox');
  });

  it('sends authenticated users without a workspace to workspace creation', async () => {
    session.isAuthenticated.mockReturnValue(true);
    session.defaultWorkspaceUrl.mockReturnValue('/new-workspace');
    await expect(
      TestBed.runInInjectionContext(() => authenticatedRootGuard({} as never, {} as never)),
    ).resolves.toBe(tree);
    expect(router.parseUrl).toHaveBeenCalledWith('/new-workspace');
  });
});
