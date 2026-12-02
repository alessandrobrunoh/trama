import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { ApiClient } from '../../core/api/api-client';
import { ApiError } from '../../core/api/api-error';
import type { OAuthAuthorizeRequest } from '../../core/api/api.types';
import { SessionStore } from '../../core/session/session.store';
import { BROWSER_NAVIGATE, OAuthConsentPage } from './oauth-consent-page';

const query = {
  response_type: 'code',
  client_id: 'cl_1',
  redirect_uri: 'http://127.0.0.1:33418/callback?x=1',
  state: 'abc+/=',
  code_challenge: 'xyz',
  code_challenge_method: 'S256',
};

const request = (over: Partial<OAuthAuthorizeRequest> = {}): OAuthAuthorizeRequest => ({
  client: { id: 'cl_1', name: 'Delta', uri: 'https://delta.dev' },
  redirectUri: 'http://127.0.0.1:33418/callback?x=1',
  requestedScope: null,
  workspaces: [
    { id: 'w1', slug: 'locked', name: 'Locked', canAuthorize: false, canAdmin: false },
    { id: 'w2', slug: 'acme', name: 'Acme', canAuthorize: true, canAdmin: false },
    { id: 'w3', slug: 'mine', name: 'Mine', canAuthorize: true, canAdmin: true },
  ],
  denyUrl: 'http://127.0.0.1:33418/callback?error=access_denied&state=abc',
  ...over,
});

async function setup(load: () => Promise<OAuthAuthorizeRequest>, lastSlug: string | null = null) {
  const api = {
    oauth: {
      request: vi.fn(load),
      approve: vi.fn(async () => ({ redirectUrl: 'http://127.0.0.1:33418/callback?code=c1' })),
    },
  };
  const session = {
    user: signal({ email: 'ale@trama.dev' }),
    workspace: signal(null),
    lastWorkspaceSlug: () => lastSlug,
  };
  const navigate = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: ApiClient, useValue: api },
      { provide: SessionStore, useValue: session },
      { provide: BROWSER_NAVIGATE, useValue: navigate },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { queryParamMap: convertToParamMap(query) } },
      },
    ],
  });
  const fixture = TestBed.createComponent(OAuthConsentPage);
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const button = (text: string) =>
    Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
  const radio = (text: string) =>
    Array.from(el.querySelectorAll<HTMLElement>('hlm-radio')).find((r) =>
      r.textContent?.includes(text),
    )!;
  const text = () => el.textContent?.replace(/\s+/g, ' ') ?? '';
  return { api, navigate, fixture, el, button, radio, text };
}

describe('OAuth consent page', () => {
  beforeAll(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterAll(() => vi.unstubAllGlobals());

  it('forwards the query, shows the client and preselects the first authorizable workspace', async () => {
    const { api, text, el, radio } = await setup(async () => request({ requestedScope: 'read' }));
    expect(api.oauth.request).toHaveBeenCalledWith(new URLSearchParams(query).toString());
    expect(text()).toContain('Delta wants to access your Trama account');
    expect(text()).toContain('http://127.0.0.1:33418');
    expect(text()).toContain('https://delta.dev');
    expect(text()).toContain('Settings → API tokens');
    expect(el.querySelector('select')).toBeNull();
    expect(el.querySelector('#oauth-workspace')?.textContent).toContain('Acme');
    expect(radio('Read only').querySelector('[data-checked="true"]')).not.toBeNull();
    expect(radio('Admin').getAttribute('data-disabled')).not.toBeNull();
  });

  it('prefers the last opened workspace and lets admins grant admin', async () => {
    const { el, radio, fixture } = await setup(
      async () => request({ requestedScope: 'admin' }),
      'mine',
    );
    expect(el.querySelector('#oauth-workspace')?.textContent).toContain('Mine');
    expect(radio('Admin').getAttribute('data-disabled')).toBeNull();
    expect(radio('Admin').querySelector('[data-checked="true"]')).not.toBeNull();
    await fixture.whenStable();
  });

  it('falls back to read & write when admin is not allowed, and approves with the query params', async () => {
    const { api, navigate, button, radio, fixture } = await setup(async () =>
      request({ requestedScope: 'admin' }),
    );
    expect(radio('Read & write').querySelector('[data-checked="true"]')).not.toBeNull();
    button('Allow')!.click();
    await fixture.whenStable();
    expect(api.oauth.approve).toHaveBeenCalledWith('acme', { params: query, scope: 'write' });
    expect(navigate).toHaveBeenCalledWith('http://127.0.0.1:33418/callback?code=c1');
  });

  it('shows an approval error inline and keeps the form', async () => {
    const { api, navigate, button, text, fixture } = await setup(async () => request());
    api.oauth.approve.mockRejectedValueOnce(new ApiError(403, 'Token limit reached'));
    button('Allow')!.click();
    await fixture.whenStable();
    expect(text()).toContain('Token limit reached');
    expect(navigate).not.toHaveBeenCalled();
    expect(button('Allow')!.disabled).toBe(false);
  });

  it('cancels to the deny URL', async () => {
    const { navigate, button } = await setup(async () => request());
    button('Cancel')!.click();
    expect(navigate).toHaveBeenCalledWith(
      'http://127.0.0.1:33418/callback?error=access_denied&state=abc',
    );
  });

  it('explains when no workspace can be authorized and only offers Cancel', async () => {
    const { button, text } = await setup(async () =>
      request({
        workspaces: [
          { id: 'w1', slug: 'locked', name: 'Locked', canAuthorize: false, canAdmin: false },
        ],
      }),
    );
    expect(text()).toContain("you can't create API tokens in any of them");
    expect(button('Allow')).toBeUndefined();
    expect(button('Cancel')).toBeDefined();
  });

  it('sends an invalid request back to the client when the API gives a redirect URL', async () => {
    const { navigate } = await setup(async () => {
      throw new ApiError(400, 'unsupported scope', 'Bad Request', undefined, {
        statusCode: 400,
        message: 'unsupported scope',
        redirectUrl: 'http://127.0.0.1:33418/callback?error=invalid_scope',
      });
    });
    expect(navigate).toHaveBeenCalledWith('http://127.0.0.1:33418/callback?error=invalid_scope');
  });

  it('shows the error without redirecting when the client or redirect URI is bad', async () => {
    const { navigate, text } = await setup(async () => {
      throw new ApiError(400, 'Unknown client', 'Bad Request', undefined, {
        statusCode: 400,
        message: 'Unknown client',
      });
    });
    expect(navigate).not.toHaveBeenCalled();
    expect(text()).toContain("This sign-in request can't be completed");
    expect(text()).toContain('Unknown client');
  });
});
