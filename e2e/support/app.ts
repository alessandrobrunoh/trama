import pg from 'pg';
import request from 'supertest';

/**
 * Direct database handle for the few specs that assert on side effects the HTTP API cannot
 * produce (expiring a token, a session or an invite). It connects lazily to `E2E_DATABASE_URL`,
 * the database the API under test runs against; `npm run e2e` sets it, `npm run e2e:remote`
 * needs it only for those specs.
 */
export class Database {
  private pool?: pg.Pool;

  private connection(): pg.Pool {
    const url = process.env.E2E_DATABASE_URL;
    if (!url)
      throw new Error(
        'E2E_DATABASE_URL is not set: this spec queries the API database directly. Set it to ' +
          'the connection string of the database the API under test uses (see e2e/README.md).',
      );
    return (this.pool ??= new pg.Pool({ connectionString: url, max: 2 }));
  }

  /** Runs one parameterised statement and returns the resulting rows. */
  async query<Row extends pg.QueryResultRow = pg.QueryResultRow>(
    sql: string,
    params: unknown[] = [],
  ): Promise<Row[]> {
    return (await this.connection().query<Row>(sql, params)).rows;
  }

  async close(): Promise<void> {
    const pool = this.pool;
    this.pool = undefined;
    await pool?.end();
  }
}

/**
 * The API under test: `getHttpServer()` is its base URL, which supertest accepts in place of an
 * in-process server, so `request(server)`, `Client` and `TokenClient` all talk to it over HTTP.
 */
export class TestApp {
  readonly db = new Database();

  constructor(private readonly baseUrl: string) {}

  getHttpServer(): string {
    return this.baseUrl;
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}

/** Connects to the API named by `E2E_API_URL` (one `TestApp` per spec file). */
export async function createTestApp(): Promise<TestApp> {
  const url = process.env.E2E_API_URL?.replace(/\/+$/, '');
  if (!url)
    throw new Error('E2E_API_URL is not set (see e2e/README.md).');
  return new TestApp(url);
}

type Server = Parameters<typeof request>[0];

let counter = 0;
export const uniq = (p = 'x') => `${p}${Date.now().toString(36)}${(counter++).toString(36)}`;

/** A logged-in browser-like client (cookie session + the CSRF header). */
export class Client {
  constructor(
    private readonly server: Server,
    private cookie = '',
  ) {}

  static async signup(server: Server, name = 'Test User'): Promise<{ client: Client; email: string; user: { id: string } }> {
    const email = `${uniq('u')}@test.dev`;
    const res = await request(server)
      .post('/api/auth/signup')
      .set('X-Requested-With', 'test')
      .send({ name, email, password: 'password123' })
      .expect(201);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]).join('; ');
    return { client: new Client(server, cookie), email, user: res.body.user };
  }

  /** Raw `Cookie` header this client sends. */
  get cookieHeader(): string {
    return this.cookie;
  }

  private with(r: request.Test): request.Test {
    return r.set('Cookie', this.cookie).set('X-Client-Id', 'test-client');
  }
  get = (url: string) => this.with(request(this.server).get(url));
  post = (url: string, body?: object) => this.with(request(this.server).post(url)).send(body);
  put = (url: string, body?: object) => this.with(request(this.server).put(url)).send(body);
  patch = (url: string, body?: object) => this.with(request(this.server).patch(url)).send(body);
  delete = (url: string, body?: object) => {
    const r = this.with(request(this.server).delete(url));
    return body ? r.send(body) : r;
  };
}

/** Bearer-token client (API tokens, agents). */
export class TokenClient {
  constructor(
    private readonly server: Server,
    private readonly token: string,
  ) {}
  private with(r: request.Test): request.Test {
    return r.set('Authorization', `Bearer ${this.token}`);
  }
  get = (url: string) => this.with(request(this.server).get(url));
  post = (url: string, body?: object) => this.with(request(this.server).post(url)).send(body);
  patch = (url: string, body?: object) => this.with(request(this.server).patch(url)).send(body);
  delete = (url: string, body?: object) => {
    const r = this.with(request(this.server).delete(url));
    return body ? r.send(body) : r;
  };
}
