# YouTubeSDK → wasm: assessment (2026-12-11)

Status: **plan only, nothing built.** The web app plays YouTube through youtubei.js on the server
(`src/lib/music/youtube.ts`), not through wasm. This note says what a wasm port of the SDK's
player/search path would take, so the decision is cheap to make later.

## What the web does today

- Search: `yt.music.search` (about 0.6 s). Play: iOS-client `getBasicInfo` → `hls_manifest_url`,
  audio-only rendition → relay (`/api/music/hls/<token>` rewrites playlist and segment URLs through
  the server, because googlevideo URLs are locked to the server's IP). hls.js loads only where the
  browser can't play HLS natively. Verified in the in-app browser with `dQw4w9WgXcQ`: native HLS and
  the hls.js path both play, seek to 150 s works, click-to-`playing` about 0.9 s on a dev server.
- When the iOS client returns **no** HLS manifest the app falls back to a progressive itag-140 URL.
  googlevideo serves only about the first 1 MiB of it (roughly a minute of audio) to a client without
  a PO token, then answers 403. The relay bounds open-ended `Range` requests to 1 MiB so playback
  starts, but it still stops there.

## Why the SDK's HLS path does not carry over as-is

Measured from the development machine on 2026-12-11, no PO token anywhere:

| Client (SDK request payload) | Result |
|---|---|
| iOS, youtubei.js `getBasicInfo` | `hls_manifest_url` for 1 of 12 music videos (`dQw4w9WgXcQ` every time) |
| MWEB / YTMUSIC via youtubei.js | playable, never an HLS manifest |
| WebSafari, MWEB, SDK-exact payload + `STS` from the homepage | `LOGIN_REQUIRED: Sign in to confirm you're not a bot` for every video tried |
| Android | `OK` but no stream URLs, SABR only (one muxed itag 18 for `dQw4w9WgXcQ`) |
| AndroidVR (1.65.10), SDK payload | `OK`, 4 audio URLs, first range 206, **mid/tail/open ranges 403** |

So the SDK's client table and fallback order are right, but from a datacenter-style IP the WEB-family
clients are bot-gated, and the clients that answer give either no HLS or URLs that die after about a
minute. The Swift app gets further because it runs on a residential IP (and can use the signed-in
TV/iOS-auth paths, `authToken != nil`, which this server doesn't have). Minting a PO token
(BotGuard) would fix the rest. That is bot-detection circumvention, so it was **not** built or run
here; videos that need one are reported as unplayable beyond the first minute.

## Splitting YouTubeSDK for a WASI target

The player/search path is about 2.2k lines (`InnerTubeAPI*.swift`, `InnerTubeClients.swift`,
`HLSManifestParser.swift`, `InnerTubeModels.swift`) and is mostly Foundation plus `URLSession`,
already guarded with `#if canImport(FoundationNetworking)` for Linux. What does not build for WASI:

| Dependency | Where | Replacement in a wasm target |
|---|---|---|
| `os` (`tubeLog`, 23 files) | everywhere | `#if canImport(os)` shim to `print` |
| `Network` (`NWPathMonitor`) | `InnerTubeAPI.swift` | drop, no reachability on wasm |
| `CryptoKit` | `+Networking` (SAPISIDHASH for auth) | drop with authenticated paths, or `swift-crypto` |
| `JavaScriptCore` | `YouTubeJSResolver` (n-descramble), `DecipherEngine` | **the real problem**: run the player JS in the host (Node `vm`, as youtubei.js does) through a JavaScriptKit callback |
| `WebKit`, `SafariServices`, `SwiftUI`, `AVFoundation`, `AVKit`, `ActivityKit`, `Combine`, `Observation` | UI, downloads, AVPlayer, web-view login | exclude from the target |
| `URLSession` | all networking | JavaScriptKit `fetch` bridge, as `ProviderSDKWasm` does for its providers |

Proposed shape, in the YouTubeSDK package (not the app repo):

1. `YouTubeCore` target: client table, request builders, `parsePlayerInfo`, `HLSManifestParser`,
   models. Foundation only. A `HTTPTransport` protocol replaces direct `URLSession` use; a
   `Descrambler` protocol replaces `YouTubeJSResolver`.
2. `YouTubeSDK` (existing) depends on `YouTubeCore` and supplies the `URLSession` transport and the
   JavaScriptCore descrambler. Apps are unchanged.
3. `YouTubeSDKWasm` executable (WASI) depends on `YouTubeCore` and JavaScriptKit, supplies a
   `fetch` transport and an n-descrambler that calls back into Node. Registered in the same wasm
   runtime queue as `ProviderSDKWasm`, or its own instance.

Cost estimate: the refactor is mostly mechanical. The two real tasks are the transport/descrambler
protocols and getting `Package.swift` to build under both Apple and WASI (`platforms:` is iOS/macOS
only today).

## Is it worth it for the web?

Not yet. The wasm port would reproduce the same client calls youtubei.js already makes, from the same
server IP, and hit the same bot gate; it adds a Swift toolchain to the web build for no new capability.
It pays off if (a) the Swift SDK gains logic youtubei.js lacks (a working signed-in path, an HLS
choice the JS library can't make) or (b) the goal is one shared code path with iOS/macOS. If either
holds, start with step 1; it also makes the SDK testable on Linux.

## Build blocker

`swift --version` is 6.4.2 but the installed SDK is `swift-6.3.2-RELEASE_wasm`; they must match.
Install the 6.3.2 toolchain (swiftly) before building any wasm target. Same blocker as the
ProviderSDK patch in `wasm-registry-and-callbacks.patch`, which is therefore still uncompiled.
