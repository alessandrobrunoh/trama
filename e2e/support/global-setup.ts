const HEALTH_TIMEOUT_MS = Number(process.env.E2E_HEALTH_TIMEOUT_MS ?? 20_000);

/**
 * Guards of the run, before any spec loads: `E2E_API_URL` is set and the API behind it answers
 * `GET /api/health`.
 */
export default async function setup(): Promise<void> {
  const url = process.env.E2E_API_URL?.replace(/\/+$/, '');
  if (!url)
    throw new Error(
      'E2E_API_URL is not set. Run `npm run e2e` (it builds and starts the API for you) or ' +
        'start the API yourself and run `E2E_API_URL=http://127.0.0.1:3000 npm run e2e:remote` ' +
        '(see e2e/README.md).',
    );

  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (res.ok) return;
      lastError = new Error(`GET ${url}/api/health answered ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `The API at ${url} is not healthy after ${HEALTH_TIMEOUT_MS} ms: ${String(lastError)}`,
  );
}
