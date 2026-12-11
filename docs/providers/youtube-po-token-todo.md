# YouTube on Vercel: what you need to build (PO token path)

Your work, not Claude's. This file maps where things plug in. The BotGuard/PO-token code itself is
yours to write; nothing here implements it.

## Why production fails today

Vercel (`bom1`) is a datacenter IP. Every player request there comes back
`LOGIN_REQUIRED: Sign in to confirm you're not a bot`, so `/api/music/play` throws
`Streaming data not available` (youtubei.js `getStreamingData`). Locally it works because your IP is
residential. A valid PO token (plus matching visitor data) is what gets the player and SABR/segment
requests through.

## References

| What | Link | Read first |
|---|---|---|
| kira (full YouTube web client built on youtubei.js + googlevideo) | https://github.com/LuanRT/kira | how it creates the session, where it gets the PO token, how it passes it to the player request and SABR |
| sabr-shaka-example (minimal version of kira) | https://github.com/LuanRT/googlevideo/tree/main/examples/sabr-shaka-example | `src/BotguardService.ts`, `src/main.ts`, `src/ShakaPlayerAdapter.ts`, `src/helpers.ts` |
| googlevideo library (SABR streaming adapter, UMP parsing) | https://github.com/LuanRT/googlevideo | `README.md`, `examples/` |
| YouTube.js docs: browser usage + proxy | https://ytjs.dev/guide/browser-usage.html, https://ytjs.dev/guide/proxies.html | browser page is marked outdated; it points at the two repos above |
| bgutils-js | https://github.com/LuanRT/BgUtils | its README + examples |

Note the example pins `youtubei.js ^18.2.0` and `bgutils-js ^4.0.3`; this repo has `youtubei.js ^17`
and `bgutils-js ^3.2.0` (already in `package.json`, unused). Expect to upgrade both.

None of these are cloned locally. Clone them somewhere outside this repo if you want to grep them.

## Local repos

- Web app (this repo): `/Users/aaravgupta/Programming/javascript/cisum`
- Swift YouTubeSDK: `/Users/aaravgupta/Programming/Swift/Packages/StreamingKit/YouTubeSDK`
  - `Sources/YouTubeSDK/Core/BotGuardClient.swift` (727 lines, unused today): your earlier Swift take on this, worth rereading for the flow.
  - `Sources/YouTubeSDK/YouTube.swift:41-48`: `poTokenProvider = nil`, the commented-out `WebViewPoTokenProvider`.
  - `Sources/YouTubeSDK/Core/InnerTubeAPI+Networking.swift:118-130`: `makeBody(includePoToken:)` puts the token in `serviceIntegrityDimensions.poToken`. Same field the web request needs.
- iOS/macOS app: `/Users/aaravgupta/Programming/Swift/SwiftUI/cisum` (don't need to touch).

## Decide first: where the token comes from

1. **Browser mints, server uses.** The user's browser produces the token and sends it with the play
   request. Closest to kira. Token is bound to the visitor data, so the server must use the same
   visitor data the browser used (send both).
2. **Server mints.** Everything stays in the Next.js function. Simpler wiring, but the challenge runs
   from the datacenter IP, which may be judged harder. Measure it.
3. **Full kira model.** Browser does the player request and SABR itself, server is only a CORS
   proxy (`/api/proxy` already exists and is an open relay, see security note below). Biggest change:
   replaces the HLS relay with Shaka + `SabrStreamingAdapter`.

Pick one before writing code. Steps below assume option 1, with notes for the others.

## Changes, in order

### 1. Session with visitor data you control
- `src/lib/music/youtube.ts`, `getSession()`: today `Innertube.create({ generate_session_locally: true })`.
  You'll need to create it with the visitor data the token was minted for (option 1) or keep one session
  and mint against its `session.context.client.visitorData` (option 2). See how `main.ts` in the example
  creates its Innertube instance.

### 2. Token source (your BotGuard work)
- New module, e.g. `src/lib/music/po-token.ts` (server, option 2) or `src/lib/music/po-token-client.ts`
  (browser, option 1). Model it on `BotguardService.ts`. Things that module has to answer:
  - where the challenge comes from and how it's run,
  - which identifier the token is bound to (visitor data vs. video id; the example shows both kinds),
  - how long a token lives and when to refresh,
  - caching: one per session, not one per play.
- Keep it behind one function like `getPoToken(binding): Promise<string>` so the rest of the code
  doesn't care how it's made.

### 3. Pass the token into the player request
- `src/lib/music/youtube.ts`, `fetchHlsPlaylist()` and `fetchStreamUrl()`: the `getBasicInfo` /
  `getStreamingData` calls. youtubei.js v18 takes a PO token on the session/options; check its typings
  after upgrading (`Innertube.create({ po_token, visitor_data })` or per-call options).
- If you call `/youtubei/v1/player` directly instead, body field is
  `serviceIntegrityDimensions: { poToken }` (same as the Swift `makeBody`).

### 4. Pass the token on the client → server hop (option 1 only)
- `src/lib/music/client.ts`, `resolvePlayback()`: add `poToken` and `visitorData` to the POST body.
- `src/app/api/music/play/route.ts`: read them, validate as plain strings with a length cap, pass to
  `resolveYouTubeStream(trackId, meta, { poToken, visitorData })`.
- Don't log the token. Don't put it in a URL.

### 5. Streams
- HLS path (`/api/music/hls/...`): segment URLs from a tokened player response may need the token
  appended (`pot=` param) depending on client. Check what kira does for the client you pick.
- Progressive/adaptive path: same question; with a valid token the 1 MiB / 403 ceiling should go away.
  Test with a mid-file range (`bytes=2000000-2262143`), not the first range.
- SABR (option 3): replace hls.js in `src/lib/music/hls-client.ts` with Shaka +
  `SabrStreamingAdapter`; `ShakaPlayerAdapter.ts` is the reference.

### 6. Serverless state (needed for any option on Vercel)
- `src/lib/music/runtime.ts` keeps stream/HLS tokens in memory per instance
  (`globalThis.__cisumStreams`). A play and its segment requests can hit different instances → 404.
  Move the token table to a shared store (Vercel KV/Upstash Redis) or sign the upstream URL into the
  token itself (HMAC + expiry, no store needed).

### 7. Verify
- Locally first, then on a Vercel preview, not production.
- Check: player response has `playabilityStatus.status === "OK"` from Vercel logs; a mid-file range
  returns 206; full song plays and seeks to the last minute.

## Already in the working tree (uncommitted, not part of the above)

- `src/lib/music/runtime.ts`: `resolveStreamByMatch()` and `playResolved()` (refactored out of
  `resolveStream`).
- `src/app/api/music/play/route.ts`: when YouTube fails, searches QQMusic/Kuwo/Tidal/Qobuz for the same
  title + artist and plays the first match that streams.
- Typecheck and lint pass. Not verified end to end (dev server died mid-test). Commit it, finish
  testing it, or `git checkout` those two files.

## Security note

`/api/proxy/[[...path]]` is public and relays any URL with your server's credentials-reflecting CORS.
If you go with option 3 and reuse it as the youtubei.js proxy, lock it to YouTube/googlevideo hosts
and require a signed-in user first.

---

## What was built (2026-12-12)

Decisions, and where they moved from the plan above:

- **Option 2 (server mints), not option 1.** Probes showed the token is bound to the **video ID**
  (a wrong-binding token got 403 while the right one got 206 on the same URL), so there is no
  visitor-data pair to carry from a browser, and step 4 (client → server token hop) is not needed.
  This matches BgUtils' research: web YouTube now uses content-bound tokens.
- **Client rotation changed.** YTMUSIC → WEB → IOS, with the token on web clients only. `pot=` does
  nothing on IOS URLs (WebPO tokens are web-client-only), and MWEB no longer returns direct audio
  URLs at all. IOS is kept as last-resort player and the only HLS-manifest source.
- **Relay tokens are HMAC-signed, not stored** (step 6): upstream URL + expiry signed into the
  token (`src/lib/music/tokens.ts`), so any Vercel instance can serve any token. Key: set
  `STREAM_SIGNING_KEY` (same value on every environment; a missing key falls back to a per-process
  random key with a warning, i.e. today's same-instance-only behavior).

Files: `src/lib/music/po-token.ts` (BotGuard minter, hosted in a jsdom realm — a bare `vm` context
does NOT work; hosting on Node's globalThis pollutes the server process), `src/lib/music/tokens.ts`
(signed relay tokens + HLS playlist rewrite), `youtube.ts` (rotation + `pot=`), the three relay
routes, play route `maxDuration = 30`. Upgraded to `youtubei.js ^18.3.0` (v18 requires the
`Platform.shim.eval` override the repo already had) and `bgutils-js ^4.0.3`, added `jsdom`.

Measured locally (2026-12-12): capped videos stream mid-file (206 at byte 2,000,000) through the
app's own resolve → token → relay path; tampered/expired tokens 404; minter ~1–5 s once per process
(works under both node and bun). Still **unverified on Vercel**: whether the player request passes
the datacenter-IP bot gate, and whether the WAA endpoints answer from there — watch the
`[youtube] <client> playability ...` and `[po-token]` lines in the preview deployment logs.
