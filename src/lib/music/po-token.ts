import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import type { ConstructorOptions } from 'jsdom';
import { BotGuardClient, getChallenge } from 'bgutils-js/botguard';
import { base64ToU8, buildURL, getHeaders, u8ToBase64, USER_AGENT } from 'bgutils-js/utils';
import type { WebPoSignalOutput } from 'bgutils-js/shared-types';

/**
 * Mints YouTube WebPO (Proof of Origin) tokens server-side with BotGuard.
 *
 * The flow (reverse-engineered; see BgUtils' README and the sabr-shaka-example):
 *   1. fetch a BotGuard challenge (interpreter script + bytecode program) from the WAA API,
 *   2. run the interpreter inside a jsdom realm — a bare `vm` context does not work, and hosting
 *      it on Node's own globalThis would pollute the whole server process,
 *   3. snapshot the VM to get a BotGuard response, exchange it for an integrity token (~12 h TTL),
 *   4. the resulting minter turns any content binding into a WebPO token in about a millisecond.
 *
 * Tokens are bound to their content binding: for streaming, that is the video ID, and googlevideo
 * only honors them on web-based clients (YTMUSIC, WEB, ...), where they lift the ~1 MiB cap that
 * unauthenticated stream URLs otherwise hit. They go on stream URLs as the `pot` query parameter
 * and on player requests as `serviceIntegrityDimensions.poToken` (youtubei.js does this when
 * `po_token` is passed to `getBasicInfo`).
 *
 * The minter is created once per process (~5 s) and refreshed by age; mint failures rebuild it once.
 */

// YouTube's web request key for the Web Anti-Abuse API (same one the web player uses).
const WAA_REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo';
// The integrity token behind a minter is reported to last ~12 h; rebuild well inside that.
const MINTER_MAX_AGE_MS = 6 * 60 * 60_000;

type WebPoMinter = {
  mint: (contentBinding: string) => Promise<string>;
};

let minterPromise: Promise<WebPoMinter> | null = null;
let minterAgeAt = 0;

/** Builds a fresh BotGuard VM + WebPO minter. Throws when YouTube changes or refuses the challenge. */
async function createMinter(): Promise<WebPoMinter> {
  const started = Date.now();

  // A throwaway browser-like realm for the interpreter, as isolated from this process as we can get
  // while still working (runScripts is required for getInternalVMContext).
  const dom = new JSDOM('<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>', {
    url: 'https://www.youtube.com/',
    referrer: 'https://www.youtube.com/',
    userAgent: USER_AGENT,
    runScripts: 'outside-only',
    // @types/jsdom no longer declares the top-level userAgent (jsdom 26 still accepts it at runtime).
  } as ConstructorOptions);

  const challenge = await getChallenge({ fetchFunction: fetch, requestKey: WAA_REQUEST_KEY });
  const interpreterJavascript = challenge.interpreterJavascript?.privateDoNotAccessOrElseSafeScriptWrappedValue;
  if (!interpreterJavascript) throw new Error('BotGuard challenge carried no interpreter script');

  const context = dom.getInternalVMContext();
  vm.runInContext(interpreterJavascript, context, { filename: 'botguard-interpreter.js' });
  if (!dom.window[challenge.globalName as string]) throw new Error('BotGuard interpreter did not attach its VM');

  const client = await BotGuardClient.create({
    program: challenge.program,
    globalName: challenge.globalName,
    globalObject: dom.window,
  });

  // The VM pushes its WebPO minter function into this array during the snapshot.
  const webPoSignalOutput: WebPoSignalOutput = [];
  const botguardResponse = await client.snapshot({ webPoSignalOutput });

  const integrityResponse = await fetch(buildURL('GenerateIT', true), {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify([WAA_REQUEST_KEY, botguardResponse]),
  });
  if (!integrityResponse.ok) throw new Error(`Integrity token request failed (${integrityResponse.status})`);
  const [integrityToken] = (await integrityResponse.json()) as [string | undefined, ...unknown[]];
  if (!integrityToken) throw new Error('Integrity token response carried no token');

  const minter: WebPoMinter = {
    mint: async (contentBinding) => {
      // typeof checks instead of instanceof: these functions and arrays come from the jsdom realm,
      // whose constructors are not the same objects as this realm's.
      const getMinter = webPoSignalOutput[0];
      if (typeof getMinter !== 'function') throw new Error('BotGuard produced no WebPO minter function');
      const mintCallback = await getMinter(base64ToU8(integrityToken));
      if (typeof mintCallback !== 'function') throw new Error('WebPO mint callback unavailable');
      const bytes = await mintCallback(new TextEncoder().encode(contentBinding));
      if (!bytes || typeof bytes.length !== 'number') throw new Error('WebPO mint produced no bytes');
      return u8ToBase64(bytes, true);
    },
  };

  console.log(`[po-token] minter ready in ${Date.now() - started}ms`);
  return minter;
}

function getMinter(): Promise<WebPoMinter> {
  // Rebuild by age so the integrity token never expires underneath a long-lived instance.
  if (minterPromise && Date.now() - minterAgeAt < MINTER_MAX_AGE_MS) return minterPromise;

  minterPromise = createMinter()
    .then((minter) => {
      minterAgeAt = Date.now();
      return minter;
    })
    .catch((error) => {
      minterPromise = null;
      throw error;
    });
  return minterPromise;
}

getMinter().catch((error) => {
  // Warmed at import like the Innertube session; the first play retries on demand.
  console.warn('[po-token] warm-up failed:', error instanceof Error ? error.message : error);
});

/**
 * A WebPO token bound to `videoId`, for the `pot` URL parameter / `po_token` request option.
 * Never log or expose the value: it is a credential for this server's IP.
 */
export async function mintPoToken(videoId: string): Promise<string> {
  const minter = await getMinter();
  try {
    return await minter.mint(videoId);
  } catch (error) {
    console.warn('[po-token] mint failed, rebuilding minter:', error instanceof Error ? error.message : error);
    minterPromise = null;
    return (await getMinter()).mint(videoId);
  }
}
