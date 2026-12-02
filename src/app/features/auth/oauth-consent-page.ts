import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  InjectionToken,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { LucideCircleAlert, LucideDynamicIcon } from '@lucide/angular';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmRadioGroupImports } from '@spartan-ng/helm/radio-group';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { ApiClient } from '../../core/api/api-client';
import { ApiError } from '../../core/api/api-error';
import type {
  OAuthAuthorizeRequest,
  OAuthScope,
  OAuthWorkspaceOption,
} from '../../core/api/api.types';
import { SessionStore } from '../../core/session/session.store';
import { AppSelect, type Option } from '../../shared/app-select';
import { AuthShell } from './auth-shell';

/** Full-page navigation away from the app (the OAuth redirect). A token so tests can observe it. */
export const BROWSER_NAVIGATE = new InjectionToken<(url: string) => void>('BROWSER_NAVIGATE', {
  providedIn: 'root',
  factory: () => {
    const doc = inject(DOCUMENT);
    return (url: string) => doc.location.assign(url);
  },
});

interface ScopeChoice {
  value: OAuthScope;
  title: string;
  hint: string;
}

const SCOPES: readonly ScopeChoice[] = [
  { value: 'read', title: 'Read only', hint: 'See tasks, projects and comments. Changes nothing.' },
  {
    value: 'write',
    title: 'Read & write',
    hint: 'Create and update tasks, comments and other work records.',
  },
  {
    value: 'admin',
    title: 'Admin',
    hint: 'Everything your role allows, including members, integrations and settings.',
  },
];

const ROW = 'items-center gap-2.5 border border-transparent p-2';
const ROW_ON = 'bg-primary/10 border-primary/40';
const NO_TOKENS = "You can't create API tokens here";

/**
 * `/oauth/authorize?<OAuth query>`: the consent page an MCP client (Delta.dev, Claude…) sends the user to.
 * Needs a signed-in user (authGuard brings them back here with the same query after signing in). The API
 * validates the request (`GET /oauth/authorize`); the user picks a workspace and an access level, and on
 * Allow the API returns the client's redirect URL, which the browser then opens.
 */
@Component({
  selector: 'app-oauth-consent-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    HlmButtonImports,
    HlmFieldImports,
    HlmRadioGroupImports,
    HlmSpinner,
    LucideDynamicIcon,
    AppSelect,
    AuthShell,
  ],
  template: `
    @if (state() === 'loading') {
      <app-auth-shell kicker="AUTHORIZE" title="Checking the request…">
        <div class="flex justify-center py-6"><hlm-spinner /></div>
      </app-auth-shell>
    } @else if (request(); as req) {
      <app-auth-shell
        kicker="AUTHORIZE"
        [title]="req.client.name + ' wants to access your Trama account'"
        [subtitle]="subtitle()"
      >
        <div class="flex flex-col gap-5">
          <dl
            class="bg-card border-border grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2 border px-3.5 py-3 text-[13px]"
          >
            <dt class="text-faint font-mono text-[10.5px] tracking-[1.2px]">APP</dt>
            <dd class="min-w-0">
              <span class="text-foreground">{{ req.client.name }}</span>
              @if (req.client.uri) {
                <span class="text-muted-foreground block truncate font-mono text-[12px]">{{
                  req.client.uri
                }}</span>
              }
            </dd>
            <dt class="text-faint font-mono text-[10.5px] tracking-[1.2px]">SENDS ACCESS TO</dt>
            <dd class="text-foreground min-w-0 font-mono text-[12px] break-all">
              {{ redirectTarget() }}
            </dd>
          </dl>

          @if (error(); as e) {
            <div
              role="alert"
              class="bg-red/10 border-red/40 text-red flex items-start gap-2 border px-2.5 py-2 text-[13px]"
            >
              <svg [lucideIcon]="alertIcon" [size]="15" class="mt-0.5 shrink-0"></svg>
              <span>{{ e }}</span>
            </div>
          }

          @if (hasAuthorizable()) {
            <hlm-field>
              <label hlmFieldLabel for="oauth-workspace">Workspace</label>
              <app-select
                controlId="oauth-workspace"
                label="Workspace"
                placeholder="Choose a workspace"
                [options]="workspaceOptions()"
                [value]="chosenSlug()"
                [disabled]="busy()"
                (valueChange)="chooseWorkspace($event)"
              />
            </hlm-field>

            <div class="flex flex-col gap-2">
              <p id="oauth-scope-label" class="text-foreground text-sm font-medium">Access</p>
              <hlm-radio-group
                class="gap-0.5"
                aria-labelledby="oauth-scope-label"
                [value]="scope()"
                [disabled]="busy()"
                (valueChange)="chooseScope($event)"
              >
                @for (o of scopes; track o.value) {
                  <hlm-radio
                    [value]="o.value"
                    [disabled]="!allows(o.value)"
                    [class]="rowClass(o.value)"
                    (click)="chooseScope(o.value)"
                  >
                    <span
                      indicator
                      class="border-faint group-data-[checked=true]:border-primary flex size-3.5 shrink-0 items-center justify-center border-[1.5px]"
                    >
                      <span
                        class="group-data-[checked=true]:bg-primary size-1.5 bg-transparent"
                      ></span>
                    </span>
                    <span class="flex flex-col gap-px">
                      <span class="text-foreground text-[13px] leading-[16px]">{{ o.title }}</span>
                      <span class="text-faint font-mono text-[10.5px] leading-[13px]">{{
                        allows(o.value) ? o.hint : 'Needs admin rights in this workspace'
                      }}</span>
                    </span>
                  </hlm-radio>
                }
              </hlm-radio-group>
            </div>

            <div class="flex gap-3">
              <button
                hlmBtn
                type="button"
                size="lg"
                variant="outline"
                class="flex-1"
                [disabled]="busy()"
                (click)="cancel()"
              >
                Cancel
              </button>
              <button
                hlmBtn
                type="button"
                size="lg"
                class="flex-1"
                [disabled]="busy() || !chosenSlug()"
                (click)="allow()"
              >
                @if (busy()) {
                  <hlm-spinner />
                }
                Allow
              </button>
            </div>
          } @else {
            <p class="text-muted-foreground text-[13px] leading-relaxed">
              {{ req.client.name }} needs an API token in one of your workspaces, and you can't
              create API tokens in any of them. Ask a workspace admin for access, then connect
              again.
            </p>
            <button
              hlmBtn
              type="button"
              size="lg"
              variant="outline"
              class="w-full"
              [disabled]="busy()"
              (click)="cancel()"
            >
              Cancel
            </button>
          }
        </div>
        <ng-container footer>
          You can revoke this connection any time in Settings → API tokens.
        </ng-container>
      </app-auth-shell>
    } @else {
      <app-auth-shell
        kicker="AUTHORIZE"
        title="This sign-in request can't be completed"
        subtitle="The app that sent you here made a request Trama can't accept."
      >
        <div class="flex flex-col gap-4">
          <div
            role="alert"
            class="bg-red/10 border-red/40 text-red flex items-start gap-2 border px-2.5 py-2 text-[13px]"
          >
            <svg [lucideIcon]="alertIcon" [size]="15" class="mt-0.5 shrink-0"></svg>
            <span>{{ invalidMessage() }}</span>
          </div>
          <p class="text-muted-foreground text-[13px] leading-relaxed">
            Go back to the app and try connecting again. If it keeps failing, its Trama connection
            settings may be out of date.
          </p>
          <a hlmBtn size="lg" variant="outline" class="w-full" routerLink="/">Go to Trama</a>
        </div>
      </app-auth-shell>
    }
  `,
})
export class OAuthConsentPage implements OnInit {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly navigate = inject(BROWSER_NAVIGATE);
  protected readonly session = inject(SessionStore);

  protected readonly alertIcon = LucideCircleAlert;
  protected readonly scopes = SCOPES;
  protected readonly state = signal<'loading' | 'ready' | 'invalid'>('loading');
  protected readonly request = signal<OAuthAuthorizeRequest | null>(null);
  protected readonly invalidMessage = signal('');
  protected readonly chosenSlug = signal('');
  protected readonly scope = signal<OAuthScope>('write');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly subtitle = computed(() => {
    const email = this.session.user()?.email;
    return email
      ? `Signed in as ${email}. Choose the workspace and how much it may do.`
      : 'Choose the workspace and how much it may do.';
  });
  protected readonly hasAuthorizable = computed(
    () => this.request()?.workspaces.some((w) => w.canAuthorize) ?? false,
  );
  protected readonly workspaceOptions = computed<Option[]>(() =>
    (this.request()?.workspaces ?? []).map((w) => ({
      value: w.slug,
      label: w.name,
      hint: w.canAuthorize ? w.slug : NO_TOKENS,
      disabled: !w.canAuthorize,
    })),
  );
  private readonly chosen = computed<OAuthWorkspaceOption | null>(
    () => this.request()?.workspaces.find((w) => w.slug === this.chosenSlug()) ?? null,
  );
  /** Where the client receives the grant: the redirect URI's origin, or the URI itself (custom schemes). */
  protected readonly redirectTarget = computed(() => {
    const uri = this.request()?.redirectUri ?? '';
    try {
      const url = new URL(uri);
      return url.host ? `${url.protocol}//${url.host}` : uri;
    } catch {
      return uri;
    }
  });

  async ngOnInit(): Promise<void> {
    try {
      const req = await this.api.oauth.request(this.queryString());
      this.request.set(req);
      this.chosenSlug.set(this.initialWorkspace(req.workspaces));
      this.scope.set(this.defaultScope(req.requestedScope));
      this.state.set('ready');
    } catch (e) {
      const err = ApiError.from(e);
      const redirectUrl = redirectUrlOf(err);
      if (redirectUrl) {
        this.navigate(redirectUrl);
        return;
      }
      this.invalidMessage.set(
        err.isNetwork ? 'Cannot reach the server. Try again in a moment.' : err.message,
      );
      this.state.set('invalid');
    }
  }

  protected allows(scope: OAuthScope): boolean {
    const ws = this.chosen();
    if (!ws?.canAuthorize) return false;
    return scope !== 'admin' || ws.canAdmin;
  }

  protected rowClass(scope: OAuthScope): string {
    const row = this.allows(scope) ? `${ROW} cursor-pointer` : ROW;
    return scope === this.scope() ? `${row} ${ROW_ON}` : row;
  }

  protected chooseWorkspace(slug: string): void {
    this.chosenSlug.set(slug);
    this.error.set(null);
    if (!this.allows(this.scope()))
      this.scope.set(this.defaultScope(this.request()?.requestedScope));
  }

  protected chooseScope(value: unknown): void {
    if (this.busy() || !isScope(value) || !this.allows(value)) return;
    this.scope.set(value);
  }

  protected async allow(): Promise<void> {
    const slug = this.chosenSlug();
    if (!slug || this.busy() || !this.allows(this.scope())) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const { redirectUrl } = await this.api.oauth.approve(slug, {
        params: this.queryParams(),
        scope: this.scope(),
      });
      // Stay busy: the browser is leaving the app.
      this.navigate(redirectUrl);
    } catch (e) {
      const err = ApiError.from(e);
      this.error.set(
        err.isNetwork ? 'Cannot reach the server. Try again in a moment.' : err.message,
      );
      this.busy.set(false);
    }
  }

  protected cancel(): void {
    const url = this.request()?.denyUrl;
    if (!url || this.busy()) return;
    this.busy.set(true);
    this.navigate(url);
  }

  /** The page's query string, every value kept (a repeated parameter is the API's to reject). */
  private queryString(): string {
    const map = this.route.snapshot.queryParamMap;
    const search = new URLSearchParams();
    for (const key of map.keys) for (const value of map.getAll(key)) search.append(key, value);
    return search.toString();
  }

  private queryParams(): Record<string, string> {
    const map = this.route.snapshot.queryParamMap;
    const params: Record<string, string> = {};
    for (const key of map.keys) params[key] = map.get(key) ?? '';
    return params;
  }

  /** The active or last opened workspace when it can be authorized, else the first that can. */
  private initialWorkspace(workspaces: readonly OAuthWorkspaceOption[]): string {
    const usable = workspaces.filter((w) => w.canAuthorize);
    const preferred = [this.session.workspace()?.slug, this.session.lastWorkspaceSlug()];
    for (const slug of preferred) {
      const match = slug ? usable.find((w) => w.slug === slug) : undefined;
      if (match) return match.slug;
    }
    return usable[0]?.slug ?? '';
  }

  /** The scope the client asked for when the chosen workspace allows it, else Read & write. */
  private defaultScope(requested: OAuthScope | null | undefined): OAuthScope {
    return requested && this.allows(requested) ? requested : 'write';
  }
}

function isScope(value: unknown): value is OAuthScope {
  return value === 'read' || value === 'write' || value === 'admin';
}

function redirectUrlOf(err: ApiError): string | null {
  const body = err.body;
  if (err.status !== 400 || !body || typeof body !== 'object') return null;
  const url = (body as Record<string, unknown>)['redirectUrl'];
  return typeof url === 'string' && url ? url : null;
}
