# Provider gap table: wasm bridge vs the app's SDKs

Written 2026-12-11. Sources read: `public/wasm/ProviderSDKWasm.wasm` (strings), `src/lib/music/runtime.ts`,
`src/app/api/music/*`, `ProviderSDK/Sources/ProviderSDKWasm/main.swift`, and the SDK packages under
`~/Programming/Swift/SwiftUI/cisum/Packages/StreamingKit/`. Nothing in the iOS/macOS repo was changed.

**What the bridge is.** `ProviderSDKWasm` is a SwiftWasm executable that links only `ProviderSDK`
(plus JavaScriptKit). It runs **server-side in Node** (`runtime.ts`, `nodejs` route handlers), so CORS never
applies to provider calls; the browser only talks to this app's own routes. It exposes exactly two entry
points: `performWasmSearch(query)` and `playWasmTrack(provider, trackId)`, plus the callbacks
`onPartialSearchResults`, `updateSearchResults`, `playAudio`.

Legend: **W** = reachable in the wasm build that ships in `public/wasm` today.
**P** = code is in `ProviderSDK` but `main.swift` does not register it; a registry patch exists
(`wasm-registry-and-callbacks.patch`) but could not be compiled here (see "Not verified").
**S** = exists only in an app SDK that is not part of the wasm package. **-** = no code anywhere.

| Source (SDK) | search | stream URL | lyrics | charts | radio | home feed | history |
|---|---|---|---|---|---|---|---|
| QQMusic (ProviderSDK) | W | W | - (declared, returns nil) | - | - | - | - |
| Kuwo (ProviderSDK) | W | W | - (declared, returns nil) | - | - | - | - |
| Tidal (ProviderSDK) | W | W | - (returns nil) | - | - | - | - |
| Qobuz (ProviderSDK) | W | W | - | - | - | - | - |
| Deezer (ProviderSDK) | P | P | - (returns nil) | - | - | - | - |
| SoundCloud (ProviderSDK) | P | P | - (returns nil) | - | - | - | - |
| Bilibili (ProviderSDK) | P | P | - (returns nil) | - | - | - | - |
| YouTube / YouTube Music (YouTubeSDK) | S | S | - (no lyrics API found) | S | - | S | - (local search history only) |
| Spotify (SpotifySDK) | S | - (metadata only) | S | S (new releases; top lists need auth) | - | S (needs session) | S (needs session) |
| LRCLIB (LyricsKit) | - | - | S | - | - | - | - |
| Radio Browser + Eclipse (RadioKit) | S | S | - | - | S | - | - |
| Airbuds (AirbudsKit) | - | - | - | - | - | - | S (needs OAuth) |
| iTunes (iTunesKit) | S | - | - | - | - | - | - |

Notes on the table:

- `ProviderSDK` also has `searchAlbums/Artists/Playlists`, lookups by id and ISRC, and quality negotiation. Only Tidal
  implements the album/artist/playlist searches; the bridge does not expose any of them.
- Every `getLyrics` in `ProviderSDK` returns `nil`, so there is nothing to bridge for lyrics yet.
- `YouTubeSDK` imports `JavaScriptCore` (signature deciphering) and `SpotifySDK` imports `swift-crypto` plus a WebKit
  OAuth target. Neither is a wasm candidate as-is. `LyricsKit` and `RadioKit` import only `FoundationNetworking`; the
  ProviderSDK already carries a `URLSession` polyfill for WASI (`Networking/WebFoundation.swift`), so those two are the
  closest to being addable to the wasm package.
- `Documentation/LiveProviderResults.*` in ProviderSDK (generated 2026-05-23) reports every provider as
  "unsupportedStreaming"; that contradicts the declared capabilities and the working Tidal/Qobuz code paths, so it was
  not used as evidence.

## What the web app does with this

- Search and playback are wired for every provider id the bridge returns (all seven are labelled in
  `src/lib/music/providers.ts`); today the shipped binary yields QQMusic, Kuwo, Tidal and Qobuz. Deezer, SoundCloud and
  Bilibili start appearing as soon as the patched wasm is built.
- Home shelves: **Jump Back In** is the browser's own listening history. **Top Songs** and **Trending** are seed-query
  federated searches, because no chart endpoint is reachable through wasm. They are placeholders for
  `YouTubeChartsClient`, and the UI is built so only the data source changes later.
- Network: provider calls run inside the Node route handlers; audio goes through `/api/music/stream/[token]`, an opaque
  server-side token to upstream URL map with a 10 minute TTL. The wildcard CORS header on that route was removed because
  the player is same-origin.

## Follow-ups (not done)

1. Build with a matching toolchain (Swift 6.3.2 + the `swift-6.3.2-RELEASE_wasm` SDK; the machine currently has only
   Swift 6.4.2, which the 6.3.2 SDK refuses to import) and apply `wasm-registry-and-callbacks.patch`
   in `~/Programming/Swift/Packages/StreamingKit/ProviderSDK`. It registers Deezer/SoundCloud/Bilibili, merges the
   track cache instead of replacing it per search (one user's search currently evicts everyone else's tracks), echoes a
   `requestId`, and adds `onPlayError`. `runtime.ts` already speaks the new protocol and still works with the old binary.
   Until then, with the shipped binary (the patch sets `wasmTrackCacheMerges`, which `runtime.ts` reads): a play for a
   track outside the last completed search re-runs a search for `artist title`, picks the same song by provider, title and
   artist, and plays that; a play that times out resets the wasm instance, because the shipped binary never reports a
   failed play and can stay wedged afterwards. Not verified end to end: on the test machine a play after a fresh search
   did not return a stream within 60 s (see the report), so treat in-browser audio as unconfirmed.
2. Charts, Home and Trending: expose `YouTubeChartsClient` / `YouTubeMusicClient.getHomePage` through wasm. Blocked on
   `JavaScriptCore` in YouTubeSDK; either split a networking-only target out of YouTubeSDK or add a Node-side shim that
   the SDK calls for the cipher step.
3. Lyrics: add `LyricsKit` (LRCLIB) to the wasm package using the WASI `URLSession` polyfill, then expose
   `getLyrics(title, artist, album, duration)`.
4. Radio: same route for `RadioKit` (`search`, `getStreamURL`).
5. Spotify and Airbuds (history, home, wrapped) need a signed-in session. Do not bring tokens into this repo; they
   need a per-user server-side session design first.

## youtubei.js on the web side (checked 2026-12-12)

`youtubei.js` (^18) is wired into `/play`: `src/lib/music/youtube.ts` searches with `yt.music.search` (about 0.6 s) and
resolves a progressive audio URL (about 0.3 s, cached per video) through the same token relay as the wasm sources.
Search and play bypass the wasm queue, so they never wait on it.

Progressive first, with a PO token: `src/lib/music/po-token.ts` mints a WebPO token bound to the video ID server-side
(BotGuard in a jsdom realm, ~1–5 s once per process, then ~1 ms per token) and it goes on the stream URL as `pot=` and
on the player request as `serviceIntegrityDimensions.poToken`. Client rotation is YTMUSIC → WEB → IOS: WebPO tokens are
only honored on web-based clients, where they lift googlevideo's ~1 MiB cap (measured 2026-12-12: seven of seven music
videos 403 mid-file without a token, 206 with one; a wrong-binding token stays 403). MWEB no longer returns direct
audio URLs at all and was dropped. IOS remains the last resort (its player request is the likeliest to answer from a
datacenter IP) and still supplies the HLS manifest.

HLS fallback: the iOS client's `hls_manifest_url` is fetched, its audio-only rendition is relayed through
`/api/music/hls/<token>` (playlist and segment URLs rewritten, googlevideo is IP-locked), and the browser plays it with
native HLS or hls.js (loaded only when needed). Start is about 0.9 s on a dev server once the track is resolved.

Relay tokens are HMAC-signed (`src/lib/music/tokens.ts`, key in `STREAM_SIGNING_KEY`), not stored in memory: the
upstream URL is signed into the token with an expiry, so a play and the audio/segment requests that follow can land on
different Vercel instances. Without the env key a per-process random key is used and cross-instance lookups fail.

Known limit: from this machine HLS came back for only 1 of 12 music videos; the tokened progressive path covers the
rest. Whether the *player* request passes the datacenter-IP bot gate (Vercel's "Sign in to confirm you're not a bot")
is still unverified; playability is logged per client (`[youtube] <client> playability ...`) for the preview
deployment. Details and the wasm-port assessment: `docs/providers/youtube-wasm-port.md`.
