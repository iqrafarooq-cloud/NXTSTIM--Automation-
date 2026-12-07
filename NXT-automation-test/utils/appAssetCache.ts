import type { BrowserContext, Page, Request, Route } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Serves the SPA's content-hashed build assets from a local disk cache, and reloads a page whose
 * entry bundle failed to arrive.
 *
 * WHY THIS EXISTS - measured 2026-09-25 against the preview host in BASE_URL:
 *   - the app ships ONE 7.98 MB entry bundle (`/assets/index-<hash>.js`, `Cache-Control:
 *     max-age=30, must-revalidate`) and every scenario opens a brand-new browser context, so every
 *     scenario downloaded all of it again - several times per run per worker;
 *   - the host served it badly: 3 of 6 cold Chromium boots failed with
 *     `net::ERR_HTTP2_PROTOCOL_ERROR` (blank white page, React never mounts), the other 3 took
 *     48-97s for that one file, and Node's HTTP client got `ECONNRESET` on 3 of 3 attempts - while
 *     the same machine pulled 9 MB from a CDN in 5.5s, so it is the host, not the network.
 *   A blank page then surfaced as "report card not visible" or a Background nav timeout: a
 *   test-looking failure with an environment cause. 39 of 42 Time Tracking failures on the
 *   2026-09-25 run were this shape.
 *
 * WHY CACHING DOES NOT HIDE A PRODUCT DEFECT: Vite names every build asset by its content hash, so
 * a given file name can only ever hold one body - a new deploy produces NEW names and therefore a
 * cache miss, never a stale hit. A real user's browser caches the bundle too. What this removes is
 * only the suite re-downloading an immutable file a hundred times. The host's unreliability is
 * still a real finding for whoever owns the environment, and every miss/failure is logged `[Env]`.
 *
 * A miss is fetched by the BROWSER (route.continue) and captured from its response, not by
 * route.fetch(): Node's HTTP/1.1 client failed every attempt above, while Chromium's HTTP/2 stack
 * got through about half the time. Once any page anywhere in the run has the file, every later
 * context is served from disk.
 */

const CACHE_DIR = path.join('tmp', 'asset-cache');
// `/assets/index-BsaWPZgQ.js`, `/assets/TimeTrackingReport-C1x2y3z4.js`, `...css` - the hash
// segment is what makes the name safe to cache forever.
const HASHED_ASSET = /\/assets\/[^/?#]+-[A-Za-z0-9_-]{8,}\.(js|css)$/;
const MAX_BOOT_RELOADS = 3;

const CONTENT_TYPES: Record<string, string> = {
  js: 'application/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
};

function cachePathFor(url: string): string | null {
  const { pathname } = new URL(url);
  return HASHED_ASSET.test(pathname) ? path.join(CACHE_DIR, path.basename(pathname)) : null;
}

/** Atomic write (temp + rename), because up to six workers can land the same file at once. */
function writeCacheFile(file: string, body: Buffer): void {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, body);
  try {
    fs.renameSync(temp, file);
  } catch {
    // Another worker won the race with an identical body (same hash, same bytes) - fine.
    fs.rmSync(temp, { force: true });
  }
}

/** True while React has not mounted anything - the state a failed entry bundle leaves behind. */
async function isAppBlank(page: Page): Promise<boolean> {
  return await page
    .evaluate(() => (document.getElementById('root')?.childElementCount ?? 0) === 0)
    .catch(() => false);
}

export async function installAppAssetCache(context: BrowserContext, baseURL?: string): Promise<void> {
  if (!baseURL) return;
  const appOrigin = new URL(baseURL).origin;
  const bootReloads = new WeakMap<Page, number>();

  await context.route(
    (url) => url.origin === appOrigin && HASHED_ASSET.test(url.pathname),
    async (route: Route) => {
      const file = cachePathFor(route.request().url());
      if (file && fs.existsSync(file)) {
        const ext = path.extname(file).slice(1);
        await route.fulfill({ status: 200, body: fs.readFileSync(file), contentType: CONTENT_TYPES[ext] });
        return;
      }
      await route.continue();
    }
  );

  // Cached on `requestfinished`, NEVER on `response`. MEASURED 2026-09-25, the hard way: the first
  // version of this file captured on `response` (fired once HEADERS arrive), and when the host's
  // HTTP/2 stream died mid-transfer Playwright still returned the partial body with status 200 - a
  // 2,976,514-byte prefix of a 7,980,625-byte bundle was cached, and every later context booted a
  // bundle that does not parse, failing the whole run as "[Env] The app never booted". A stream
  // that dies fires `requestfailed` instead, and the received byte count must also match the
  // declared Content-Length, so a partial body cannot be cached by either route.
  context.on('requestfinished', async (request: Request) => {
    const url = request.url();
    if (!url.startsWith(appOrigin)) return;
    const file = cachePathFor(url);
    if (!file || fs.existsSync(file)) return;
    // A fulfilled (cache-hit) request also fires this event; existsSync above skips it.
    const response = await request.response().catch(() => null);
    if (!response || response.status() !== 200) return;
    const body = await response.body().catch(() => null);
    if (!body || body.length === 0) return;
    // Compare the body actually being cached, not `request.sizes().responseBodySize`. MEASURED
    // 2026-09-29: once staging served assets over HTTP/1.1, that counter read a constant ~896
    // bytes OVER Content-Length (authSession-*.js: 1238 reported, 342 real per curl), so every
    // intact file was refused. A compressed response's body() is decoded and cannot be compared
    // to the encoded Content-Length, so only an identity-encoded body is length-checked.
    const declared = Number(await response.headerValue('content-length').catch(() => null));
    const encoding = (await response.headerValue('content-encoding').catch(() => null)) ?? 'identity';
    if (encoding === 'identity' && Number.isFinite(declared) && declared > 0 && body.length !== declared) {
      console.log(`[Env] NOT caching ${path.basename(file)}: received ${body.length} of ${declared} declared bytes`);
      return;
    }
    writeCacheFile(file, body);
    console.log(`[Env] cached ${path.basename(file)} (${body.length} bytes) - later contexts in this run are served from disk`);
  });

  context.on('requestfailed', async (request: Request) => {
    if (request.resourceType() !== 'script' || !request.url().startsWith(appOrigin)) return;
    const frame = request.frame();
    const page = frame.page();
    const errorText = request.failure()?.errorText ?? 'unknown error';
    const assetPath = new URL(request.url()).pathname;
    // Only a BLANK page is reloaded. A lazy chunk failing on a page that is already mounted leaves
    // state a reload would throw away mid-step, so that case is logged and left to the step.
    if (frame !== page.mainFrame() || !(await isAppBlank(page))) {
      console.log(`[Env] staging failed to serve ${assetPath} (${errorText}) on a mounted page - not reloading`);
      return;
    }
    const attempt = (bootReloads.get(page) ?? 0) + 1;
    if (attempt > MAX_BOOT_RELOADS) {
      console.log(`[Env] staging failed to serve ${assetPath} (${errorText}) ${MAX_BOOT_RELOADS} times - giving up; the app never booted`);
      return;
    }
    bootReloads.set(page, attempt);
    console.log(`[Env] staging failed to serve ${assetPath} (${errorText}) - page is blank, reloading (${attempt}/${MAX_BOOT_RELOADS})`);
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
  });
}
