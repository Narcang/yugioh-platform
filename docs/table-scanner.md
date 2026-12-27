# Card recognition at the table

Open the Cards panel and start recognition. The room selects the correct game catalogue. Choose your own webcam or a remote player's video; duplicate player names get a seat number in the selector. The confirmed match shows the reference image. Declaring it is an explicit action that uses the table's existing card-declaration channel and history. Recognition alone never broadcasts a card or changes the digital board.

`GameRoom` supplies its existing media streams and rotation metadata. `TableCardScanner` observes one selected stream, using the same local worker and geometric thresholds as `/scanner`. Two matching readings confirm a card. It never requests another camera or stops tracks owned by the call. Disabling recognition, changing sources, changing rooms/games, selecting logs, or losing a source terminates the worker and clears its result. Camera pause/resume and local/remote rotation are supported. Hidden tabs pause analysis. Failed reference fetches are removed from the pack cache so a later frame can retry.

Declarations include the catalogue card ID, game and room along with the existing name/image/timestamp fields. Old peers remain compatible. Incoming declarations tagged for another room/game are ignored; late legacy effect lookups cannot broadcast into a different room. Manual search remains available. Dragon Ball and Riftbound declarations no longer fall through to the Yu-Gi-Oh effects API.

All six existing UI languages have scanner controls and preview messages. Localized room paths such as `/en` activate the same media provider as `/`.

Simultaneous joins now serialize WebRTC offers and allow a five-second presence grace period before removing a peer, so transient metadata syncs do not tear down the call. Team/rotation metadata is broadcast immediately and stored in a coalesced presence snapshot at most once per 6.5 seconds, below Supabase's five updates per thirty seconds per-client limit. Revisions prevent a delayed snapshot from undoing newer broadcast metadata. Pending timers are cancelled on room exit.

RTC configuration is loaded once before joining from the same-origin, uncached `POST /api/rtc-config` endpoint. `WEBRTC_ICE_SERVERS_JSON` is a server-only sensitive Vercel variable; no relay credentials are embedded in source or static bundles. ICE credentials are necessarily delivered to the calling browser, including guests, as before; this is not a temporary-credential issuer. The existing relay configuration is preserved. Invalid/missing configuration or an eight-second fetch timeout falls back to public STUN. Cross-origin browser requests are rejected. A future relay-provider migration to short-lived credentials remains separate from this release.

Builds restore all six checksum-pinned reference indexes and their validated packs from the official site, falling back to our immutable verified preview for the first release. Only public catalogue assets are copied. Source builders remain the fallback when a verified snapshot is unavailable. This publishes the already-tested corpus without a long regeneration step. No database schema, account, room or deck data is changed by the feature.

Checks:

- `node scripts/test-table-scanner.cjs`: two guest browsers with synthetic public-card video fixtures. Room metadata lookups are mocked; Supabase Realtime signalling, live WebRTC media and data channels are real. No database room/account is created. All six games cover local/remote recognition, explicit declaration received by the peer, stopping without ending the call, and mobile interaction. The Yu-Gi-Oh case additionally checks a failed reference fetch/retry, local/remote rotation, camera pause/resume, peer departure, and a live room/game switch.
- `node scripts/test-table-scanner-multiplayer.cjs`: four Magic/Commander browsers, rapid rotation changes, presence rate-limit checks, all three remote sources, duplicate-name disambiguation, and declaration received by every peer with all connections preserved.
- `node scripts/test-table-scanner-locales.cjs`: localized room, camera and recognition flow for English, Spanish, French, German and Portuguese.
- `node scripts/test-scanner-games-ui.cjs`: standalone lab regression.

Use `BASE_URL` to target the local server, preview or official site. Synthetic videos verify the integration; physical-card, reflection and severe-blur limitations remain as documented in `multigame-scanner.md`. The reference image does not authenticate a printing, language, rarity or foil finish.
