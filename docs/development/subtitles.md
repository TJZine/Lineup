# Subtitles (Engineering)

This document is a living “what we do and why” for subtitles on webOS, plus the known failure modes and the debugging signals Lineup emits.

## Goals

- Make **embedded text subtitles** (especially SRT/SubRip) reliable.
- Keep the UX **simple** (streaming-app expectations) while preserving power options (direct-only and burn-in).
- Avoid leaking Plex tokens (URLs must be redacted in logs).
- Avoid persisting subtitle track selections across items/channels (webOS subtitle handling is brittle).

## Terminology

- **Direct**: A subtitle stream can be fetched directly from Plex (often has a `key`).
- **Extract**: Lineup asks Plex to extract/serve the selected subtitle stream as text, then converts to WebVTT.
- **Lineup sidecar**: Lineup-local out-of-band text subtitle rendering, not PMS native/HLS `subtitles=sidecar` delivery. This includes direct/key-backed WebVTT track
  attachment and fetch/extract/convert-to-blob VTT paths.
- **Burn-in**: Lineup asks Plex to burn subtitles into the video stream (forces transcoding).
- **`subtitleDelivery: 'embed'`**: Legacy diagnostics/contract value for a
  native-or-unknown/unhandled category. The selected subtitle is neither a
  recognized Lineup sidecar text format nor a recognized burn-in-required
  format. This is not proof that webOS or the HTML video element renders that
  embedded subtitle.

## Current architecture

### Track discovery

- `PlexStreamResolver` returns `StreamDecision.availableSubtitleStreams`.
- `PlaybackRecoveryManager` maps those to `SubtitleTrack[]` and builds `StreamDescriptor.subtitleContext`.
- `VideoPlayer` loads tracks via `SubtitleManager`.
- Subtitle track selections are not persisted; only language preferences influence auto-selection.
- Missing `lineup_subtitle_language` means Auto/Plex. Lineup does not seed that setting from the active Plex user at startup; playback reads the Plex user's preferred subtitle language dynamically only when there is no app language override.
- `StreamRequest.subtitleStreamId` is treated as **strict**: if the requested subtitle stream is not present in any selectable media version/part, `resolveStream()` throws `SUBTITLE_STREAM_NOT_FOUND` rather than silently dropping the selection.

Key files:
- `src/modules/plex/stream/resolver/PlexStreamResolver.ts`
- `src/modules/player/PlaybackRecoveryManager.ts`
- `src/modules/player/VideoPlayer.ts`
- `src/modules/player/SubtitleManager.ts`

### WebOS constraints (practical)

- `<track src="...">` **cannot send auth headers** (Plex token/header), and token-in-URL has tradeoffs.
- Older embedded Chromium builds can fail `fetch()` on some responses (chunked encoding issues), where XHR succeeds.
- `HTMLTrackElement` is most reliable with **WebVTT**. SRT/subrip often requires conversion.

## What Lineup tries (in order)

When a user selects a subtitle track that isn’t already “ready”, `SubtitleManager`
uses Lineup sidecar-style local rendering: it fetches the subtitle text and
converts to WebVTT, then attaches it as a `blob:` URL.

### Attempt A: direct subtitle stream

Try `/library/streams/{id}` (or `track.key` when present), with a few auth variants:

- token in query
- token in header
- +`download=1` variants

### Attempt B: PMS universal subtitle extraction

If direct stream fails (common for keyless/embedded), request:

- `GET /video/:/transcode/universal/subtitles`
  - `path=/library/metadata/{ratingKey}`
  - `mediaIndex={selected}`
  - `partIndex={selected}`
  - `subtitleStreamID={streamId}`
  - `format=srt`
  - `download=1`
  - best-effort identity params (`X-Plex-*`) + token

Lineup then runs `normalizeSubtitleToVtt()` and uses a VTT `Blob`.

This endpoint is an extraction/fallback source for Lineup-local rendering. Its
use does not mean the HLS playback URL requested PMS native sidecar subtitle
delivery; current non-burn HLS playback sends PMS `subtitles=none` and keeps
subtitle rendering in Lineup.

### Burn-in escalation (Full mode)

If **Subtitle Mode = Full (Burn-in, default)**, Lineup triggers a best-effort burn-in reload when needed:

- immediately for burn-in formats (PGS/ASS/etc) when selected in Playback Options
- immediately for keyless embedded text tracks in Playback Options (avoid exposing broken Extract UX)
- when extraction fails after a normal selection attempt

- `PlaybackRecoveryManager.attemptBurnInSubtitleForCurrentProgram(trackId, reason)`
- `PlexStreamResolver.resolveStream({ directPlay: false, subtitleMode: 'burn', subtitleStreamId })`
- Before starting the HLS burn-in transcode, `PlexStreamResolver` selects the requested embedded subtitle on the chosen PMS media part with `PUT /library/parts/{partId}?subtitleStreamID={streamId}`. PMS needs that part-level selected state for keyless embedded SRT burn-in; `subtitles=burn&subtitleStreamID=...` alone is not enough for the observed path. When burn-in subtitles are disabled, the resolver clears that PMS part selection with `subtitleStreamID=0` before resolving the no-subtitle reload.
- Burn-in requests fetch PMS `/video/:/transcode/universal/decision` evidence even when debug logging is off. Lineup only treats a subtitle as already burned in when PMS reports the selected subtitle stream with `decision="burn"`.
- Player descriptors also carry a local, player-only extraction-suppression context for requested burn-in. This prevents Lineup sidecar extraction for that selected track even when PMS decision evidence does not confirm visual burn-in; it is not persisted and is not a Plex contract.

## The “embedded SRT doesn’t work” cluster

Historically, the most common causes:

1. **Wrong `mediaIndex`/`partIndex`** for the selected stream version.
2. **Keyless streams** where `/library/streams/{id}` is unsupported (sometimes 501).
3. **Auth/identity quirks** for the universal subtitle endpoint depending on server/profile matching.
4. **Transport quirks on webOS** (fetch works on desktop, fails on TV; XHR works on TV).
5. **Non-VTT text formats** being attached directly to `<track>` (works inconsistently).

Lineup now carries `mediaIndex`/`partIndex` through to the universal subtitle extraction URL and avoids attaching non‑VTT sources as `<track src>`.

## Auto-selection semantics

Lineup owns subtitle auto-selection from already-resolved Plex stream metadata. It intentionally does not implement Plex account foreign-audio auto mode in the client.

Selection order:

1. `Subtitle Mode = Off` selects no subtitle tracks.
2. An explicit Lineup language override wins over the Plex user's preferred subtitle language.
3. When the Lineup language is unset, playback uses the active Plex user's preferred subtitle language dynamically.
4. Language matching accepts Lineup's supported two-letter codes, common Plex three-letter codes, and supported display names such as `en`, `eng`, and `English`.
5. If forced subtitles are preferred, a forced track wins within the matched language.
6. If no Lineup/Plex language match exists and exactly one eligible forced track exists, forced preference may select it before default fallback.
7. Otherwise Lineup selects the exact subtitle track flagged as default, if one is present.

## Debugging

Enable:
- `lineup_subtitle_debug_logging=1` (Settings → Developer → Subtitle Debug Logging)

Look for `[SubtitleDebug]` JSON logs. Helpful events:

- `subtitle_tracks_discovered` (counts and codecs)
- `subtitle_track_deferred` (non-VTT requires conversion)
- `subtitle_fallback_used` (why conversion path started)
- `subtitle_fetch_error` (includes attempt + status + redacted URL)
- `subtitle_conversion_result` (format detected + bytes)
- `subtitle_track_ready` / `subtitle_track_error`

### Quick triage matrix

- Many `subtitle_fetch_error` with `html_response`: likely auth/redirect/captive portal/plex sign-in page.
- `subtitle_text_fetch_failed*` (fetch exceptions): webOS transport quirk; XHR fallback may succeed.
- Repeated failures on `/video/:/transcode/universal/subtitles`: check required identity/query params and profile matching.
- Burn-in succeeds but Extract fails: likely PMS subtitle extraction endpoint behavior vs stream endpoint behavior.
- `SUBTITLE_STREAM_NOT_FOUND`: `StreamRequest.subtitleStreamId` was not present where `resolveStream()` expected it.
  - Failure path A (strict selection; before media+part selection): `resolveStream()` could not find any selectable media version/part containing `subtitleStreamId` (stale ID, media versions changed, selection constraints excluded the version that had it). Verify the `subtitleStreamId` against the currently loaded/selectable media versions + parts (ensure metadata is fresh and selection filters or ingest jobs haven’t removed/renamed the stream); then re-sync stream metadata or clear the stale selection.
  - Failure path B (burn-in only; after mediaIndex/partIndex selection): burn-in was requested, but the selected part does not contain `subtitleStreamId`. Confirm the subtitle appears in the selected media version + part metadata and that the selected part/version wasn’t changed before the burn-in retry.
- `subtitleDelivery: 'embed'`: native-or-unknown/unhandled by Lineup. Treat it
  as a classification gap for support/debugging, not proof of native embedded
  subtitle rendering on webOS.

## Future experiments (if embedded still fails)

- Try requesting alternate formats for universal subtitles:
  - `format=vtt` / `format=webvtt` (keep conversion but accept server-vtt when present).
- Consider “always blob-fetch” for subtitles (even VTT) to avoid `<track src>` auth/CORS quirks.
- Cache extracted VTT per session (avoid re-fetching on reselect).
- UI affordance: “Try Burn‑in” action in Playback Options (explicit instead of only automatic in Full mode).
- Research PMS native sidecar/embedded/segmented subtitle delivery only with
  separate PMS/webOS empirical proof and URL-policy contract planning. Do not
  infer that support from Lineup's current local sidecar paths or from
  `/video/:/transcode/universal/subtitles`.

## Remaining decisions and physical evidence

- **Legacy language values (F6).** No automatic migration. Nonempty stored
  language values remain app overrides, even for previously seeded values and
  languages outside the current list. Their provenance is unknown. An Auto/Plex
  display fallback does not clear storage. Dynamic Plex fallback requires clearing
  the override or an approved migration.
- **Additional diagnostics (F7).** Add fields only after support identifies a
  missing signal. Consider forced/default flags, redacted key presence, fetch
  path and burn requested/confirmed. Preserve decision timing and exclude raw
  keys, URLs and tokens.

In the May 26 keyless SRT case the stream endpoint returned 501 and universal
extraction returned 400. A valid HLS manifest alone provided no visual proof.
Selecting the stream on its exact media part before starting a fresh session
produced the matching burn decision. A separate Off control had different
segments, and the test restored and verified the cleared part selection. Earlier
comparisons reused sessions and were inconclusive. The browser capture lacked
dialogue, the simulator failed to display the path, and LG C3 acceptance remains open.

Recheck endpoint, media part, selected stream and resource identity
against the current PMS version. Compare external VTT/SRT, embedded text,
ASS/SSA and bitmap subtitles on direct and HLS paths. Separate transport,
conversion, cue activation and visible rendering. Check current Plex API and LG
engine documentation, HTML text-track behavior and WebVTT rules before changing
policy. Community client behavior alone cannot establish webOS support.

For burn-in, use fresh sessions for the chosen stream and an Off control at the
same timestamp. Confirm part selection before start, the matching stream's PMS
burn decision, visible output on the TV and removal after switching Off or
changing programs. Compare startup, seeking, retry and server cost under the
same conditions. Compare Lineup with a direct PMS request and a first-party
Plex client on the same server, part, subtitle, quality and time window.
The reported high CPU cost remains unexplained. Record hardware acceleration,
CPU/GPU load, output profile and codec decisions before attributing cost to
composition or request policy. Change one variable at a time.

Simulator failure and a successful decision alone leave the
physical result open. Retain the [Plex Home token investigation](../qa/reports/2026-07-16-qa-021-plex-home-pms-token-investigation.md)
and [LG observations](../qa/reports/2026-09-01-lg-c3-physical-qa.md).

For protocol and platform research, start with the [PMS API](https://developer.plex.tv/pms/),
[Plex delivery modes](https://support.plex.tv/articles/200250387-streaming-media-direct-play-and-direct-stream/),
[local subtitles](https://support.plex.tv/articles/200471133-adding-local-subtitles-to-your-media/),
[account preferences](https://support.plex.tv/articles/204985278-account-audio-subtitle-language-settings/),
[LG media formats](https://webostv.developer.lge.com/develop/specifications/video-audio-250)
and [LG streaming protocols](https://webostv.developer.lge.com/develop/specifications/streaming-protocol-drm).
For browser delivery, check [text tracks](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/track),
[mixed content](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Mixed_content)
and [object URL disposal](https://developer.mozilla.org/en-US/docs/Web/API/URL/revokeObjectURL_static).
Verify applicability to the target server and webOS versions.
