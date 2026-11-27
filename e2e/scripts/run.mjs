#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';

/**
 * Black-box e2e run (`npm run e2e`). See e2e/README.md.
 *
 * What it owns, in order:
 *  1. a disposable database (`trama_e2e` by default). It refuses to run when that database
 *     already exists, so it can never overwrite or drop data it did not create,
 *  2. the Rust API: `cargo build --release` in `server-rs/` (skipped when `TRAMA_API_BIN`
 *     names a prebuilt binary) started on a free port with NODE_ENV=test; the server applies
 *     its own migrations,
 *  3. `vitest run` with `E2E_API_URL` and `E2E_DATABASE_URL` pointed at them,
 *  4. teardown: stop the API, drop the database it created, exit with vitest's code.
 */

const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  'postgres://delta:delta@localhost:5435/trama_e2e';
// How long to wait for the API to boot and answer /api/health.
const BOOT_TIMEOUT_MS = Number(process.env.E2E_BOOT_TIMEOUT_MS ?? 60_000);

const e2eDir = fileURLToPath(new URL('..', import.meta.url));
const rustDir = fileURLToPath(new URL('../../server-rs/', import.meta.url));

const log = (m) => console.log(`[e2e] ${m}`);

const dbName = decodeURIComponent(new URL(DATABASE_URL).pathname.slice(1));

function adminUrlOf(dbUrl) {
  const url = new URL(dbUrl);
  url.pathname = '/postgres';
  return url.toString();
}

const quoteIdent = (name) => `"${name.replaceAll('"', '""')}"`;

async function withAdmin(fn) {
  const client = new pg.Client({ connectionString: adminUrlOf(DATABASE_URL) });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function createDatabase() {
  if (dbName.length > 63 || !/^trama_e2e(?:_[a-z0-9]+)*$/.test(dbName))
    throw new Error(
      'The e2e database is dropped at the end of the run, so it must be named trama_e2e or ' +
        `trama_e2e_<suffix> (got "${dbName}"). Use the remote mode to test any other database.`,
    );
  await withAdmin(async (client) => {
    const existing = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [dbName],
    );
    if (existing.rowCount)
      throw new Error(
        `Database ${dbName} already exists and was not created by this run; refusing to ` +
          'overwrite it. Drop it yourself or choose another E2E_DATABASE_URL.',
      );
    await client.query(`CREATE DATABASE ${quoteIdent(dbName)}`);
  });
  log(`created disposable database ${dbName}`);
}

async function dropDatabase() {
  await withAdmin((client) =>
    client.query(`DROP DATABASE IF EXISTS ${quoteIdent(dbName)} WITH (FORCE)`),
  );
  log(`dropped database ${dbName}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function apiBinary() {
  if (process.env.TRAMA_API_BIN) return process.env.TRAMA_API_BIN;
  log('cargo build --release (first builds can take several minutes)');
  const build = spawnSync(
    'cargo',
    ['build', '--release', '--bin', 'trama-api'],
    { cwd: rustDir, stdio: 'inherit' },
  );
  if (build.status !== 0) throw new Error('cargo build --release failed');
  const meta = spawnSync(
    'cargo',
    ['metadata', '--format-version', '1', '--no-deps'],
    { cwd: rustDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (meta.status !== 0) throw new Error('cargo metadata failed');
  const targetDir = JSON.parse(meta.stdout).target_directory;
  return path.join(targetDir, 'release', 'trama-api');
}

function startApi(binary, port) {
  log(`starting ${binary} on port ${port}`);
  const child = spawn(binary, [], {
    cwd: rustDir,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL,
      NODE_ENV: 'test',
      SEED_DEMO: 'false',
      TRAMA_ENABLE_ADMIN_RESET: 'true',
      // events-stream-visibility waits for the stream to notice an access change.
      TRAMA_SSE_RECHECK_MS: '100',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`[api] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[api] ${d}`));
  return child;
}

async function waitHealthy(baseUrl, child) {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(
        `The API exited before becoming healthy (${child.exitCode ?? child.signalCode})`,
      );
    try {
      const res = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (res.ok) return;
      lastError = new Error(`GET /api/health answered ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `The API is not healthy after ${BOOT_TIMEOUT_MS} ms: ${String(lastError)}`,
  );
}

function stop(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const killed = setTimeout(() => child.kill('SIGKILL'), 5_000);
    child.once('exit', () => {
      clearTimeout(killed);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

let vitest;

function runVitest(baseUrl) {
  const child = (vitest = spawn(
    process.execPath,
    [path.join(e2eDir, 'node_modules/vitest/vitest.mjs'), 'run'],
    {
      cwd: e2eDir,
      env: {
        ...process.env,
        E2E_API_URL: baseUrl,
        E2E_DATABASE_URL: DATABASE_URL,
      },
      stdio: 'inherit',
    },
  ));
  return new Promise((resolve) =>
    child.on('exit', (code) => resolve(code ?? 1)),
  );
}

let api;
let ownsDatabase = false;
let exitCode = 1;

// On Ctrl-C or SIGTERM stop the children; the `finally` below then drops the database.
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    api?.kill('SIGTERM');
    vitest?.kill('SIGTERM');
  });

try {
  await createDatabase();
  ownsDatabase = true;
  const binary = apiBinary();
  const port = await freePort();
  api = startApi(binary, port);
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitHealthy(baseUrl, api);
  exitCode = await runVitest(baseUrl);
} catch (error) {
  console.error(
    `[e2e] ${error instanceof Error ? error.message : String(error)}`,
  );
  exitCode = 1;
} finally {
  if (api) await stop(api);
  if (ownsDatabase) {
    try {
      await dropDatabase();
    } catch (error) {
      console.error(`[e2e] teardown failed: ${String(error)}`);
    }
  }
}

process.exit(exitCode);
