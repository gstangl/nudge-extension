# Nudge — Test Protocols

Structured testing in three suites. Every entry: what it guards, how it runs,
last result. Legend: ✅ passed · ⚠️ passed with finding · ⬜ not yet run.

## Mandatory text input and submission — Safari and Chrome

Text entry and delivery are release gates. Run `node test/input-contract.mjs`:
real keyboard and pointer actions on HTTP **and HTTPS**, an isolated bridge/store,
and a page whose early window/document capture handlers take canvas shortcuts
and steal focus after three keys. `run-browser-regression.mjs` includes this gate
immediately after Suite A, so CI must pass it on every extension change.

A `.fill()` call, assigning `.value`, or dispatching artificial keyboard events
cannot prove this gate: they bypass the page keyboard handling that broke real
input. Check the field after the third character, pause, then continue typing.

| Contract | Required proof |
|---|---|
| I01 Continuous typing | Composer and History amendment accept a full sentence beyond three characters, including shortcut letters, numbers, spaces and Unicode; retain focus and exact text after a pause |
| I02 Editing and multiline | Real arrow, Backspace and Shift+Enter actions preserve the expected text, selection/caret and focus; Shift+Enter inserts a newline |
| I03 Submission | Composer Enter and Send click store the exact prompt once and close the composer; Tab reaches the controls and Space activates Send |
| I04 History amendments | Enter and the amendment button append the exact text once to the original prompt; multiline entry works |
| I05 Page isolation | Nudge keydown/keypress/keyup do not trigger canvas shortcuts or move focus; ordinary page inputs, canvas shortcuts and P/F switching from the toolbar still work; preserve the existing Escape/dialog contract |
| I06 Failed delivery | A rejected transport retains exact typed work durably across reload; reconnect delivers once and leaves the input controls usable |
| I07 Real-browser acceptance | Repeat typing, editing, keyboard/button submission and amendments in the actual target app in each browser; native clipboard, IME composition and browser/editor-specific focus behavior require their own real-browser evidence |

Retain the browser version, resource digest, per-case result and screenshots.
Chromium automation does not close real Safari acceptance. The existing shared
parity runner additionally checks real pointer/keyboard interaction in each
runtime; its ordinary fixture alone did not cover early canvas capture handlers.

## Mandatory toolbar interaction parity — Safari and Chrome

The floating **in-page** Nudge toolbar is a release gate, not optional visual
polish. Its grip moves it within the page viewport; it is not an OS window that
can be dragged outside the browser. Test the same behavior in real Safari and
Chromium. A Chromium result cannot close the Safari column.

| Contract | Automated coverage | Additional real-browser acceptance |
|---|---|---|
| T01 Grip drag | Shared core: three repeated real pointer drags; both X/Y coordinates and reload persistence; dragging while Pick and Freeform are active without creating a mark | Verify grabbing the small six-dot handle with mouse and trackpad in each browser |
| T02 Release and repeat | Shared core: move pointer after release, toolbar stays put and dragging state clears; next drag still works | Leave/re-enter the browser while dragging; switch app/tab mid-drag, release, return and drag again; no stuck capture |
| T03 Bounds and resizing | Shared core: all four viewport corners, shrink/restore the window, entire toolbar and grip stay reachable | Safari and Chrome zoom, docked DevTools, narrow windows; keep the handle reachable even when the toolbar cannot fully fit |
| T04 Controls after dragging | Shared core: real Status/Switch session/Queue clicks and Escape at all four corners; bottom menus flip above. Repeated Pick/Cancel, Freeform/send, composer typing and multi-select after repositioning. Suite L: growing queue, real wheel scroll and narrow resize | No accidental drag, page navigation or swallowed input; retain separate Safari runtime results |
| T05 Page isolation and focus | Shared core outside-click/near-miss test; Suites M/O/P/Q cover page dialogs, Escape, multi-select and reload | Check the actual target app, not only the fixture; no dismissed page dialogs or lost draft/caret |
| T06 Capture independence | Shared core exact clean pixels; Suite Y bounded capture recovery | Toolbar remains usable during denied/throttled/stalled Safari capture; no toolbar/lasso in submitted evidence |
| T07 Native visibility toggle | Worker units: early action/command registration and icon-failure isolation | Use the native browser icon and Alt+C (Option+C on macOS) repeatedly: fully hide/show one toolbar, preserve position, then drag again. Repeat after extension + page reload and after background idle; no fixed/unfixed mode |

Commands: `node test/browser-parity.mjs --chromium --headless` for automated
Chromium implementation verification; `node test/safari-e2e.mjs` for real Safari.
Run visible Chrome as well by omitting `--headless`. Retain separate browser
versions, resource hashes, assertions and screenshots in the evidence ledger.
Record unexecuted/manual cases as **not tested**, never as inherited passes.
The former drag assertion checked only X; the shared test now explicitly checks
Y and post-release stability too. Native Safari toolbar-icon behavior is a
separate installation gate, not proven by dragging this in-page toolbar.

**Runners**
- `NUDGE_PORTLESS_BIN=<installed-cli-file> node test/safari-portless-transport.mjs` —
  real Safari page HTTP/WS and POST delivery against two new Portless worktrees,
  isolated proxy/bridge/store and distinct internal server ports. Requires
  macOS, Safari 26+, Remote Automation and Node 24+ with Portless installed.
  Checks direct-loopback transport with explicit test owner selection first,
  then named-host transport with automatic worktree binding. System DNS must
  resolve `task-a.app.localhost` and `task-b.app.localhost` to loopback for the
  named lane. The test never updates `/etc/hosts`; missing DNS exits nonzero.
  `--direct-only` is an explicitly separate transport subset. Neither mode
  establishes extension UI, native permissions, screenshots or idle-model wake.
- `NUDGE_PORTLESS_BIN=<installed-cli-file> node test/portless-worktrees.mjs` —
  real Git worktrees, an isolated real Portless proxy on a random side port,
  two real servers/watchers and Chromium extension delivery. Requires Node 24+
  and an installed Portless CLI; never reuses the live proxy or prompt store.
  Repeat with `--tls` for HTTPS (isolated certificates, no system trust changes);
  add `--visible` for visible Chromium. Both lanes check `status --check`,
  listener ownership with shared proxy route PIDs and explicit `watch --url`.
  Guards automatic late-start binding, full-host ownership, distinct internal
  ports, no cross-wake, URL-scoped CLI, native hooks, older watcher pairing
  and reload. Run after preview-discovery, host-claim or Skill binding changes.
- `node test/e2e.mjs` — **Suite A**, isolated: own bridge on side port 4720 +
  fresh `/tmp` store, demo page; the test browser's extension is re-pointed via
  `chrome.storage.local.nudgePort`. Run after ANY extension/bridge change.
  All-or-nothing (first FAIL exits).
  Also run `NUDGE_APP_HOST=task-a.app.localhost NUDGE_HEADLESS=1 node test/e2e.mjs`
  after local-host admission changes: the real extension runs on a nested named
  origin while its bridge endpoint retains direct-loopback Host validation.
- `node test/browser-protocol.mjs` — source-bound evidence, foreign-origin
  rejection, idempotent submission and withdrawal-replay protocol coverage on
  side port 4821. No browser is claimed by this runner.
- `node test/bridge-boundary.mjs` — random side port and fresh retained store:
  independent Host/Origin HTTP and WS matrix, malformed/oversized annotations,
  historical-record restart, split UTF-8 and original-recipient withdrawals.
  Run after any HTTP, store or withdrawal change. Not browser acceptance.
- `node test/bridge-realtime.mjs` — fresh bridge/store per case on random side
  ports: invalid UTF-8 and oversized WS frames close only the offending client;
  healthy peers still receive updates. Live agent metadata/wake changes reach
  connected clients without broadcasting on freshness-only heartbeats. Run
  after any WS admission, error handling or roster change. Not browser acceptance.
- `node test/bridge-lifecycle.mjs` — bridge identity capabilities and one-writer
  store lease coverage on side ports 4822--4823.
- `node test/safari-e2e.mjs --smoke` — deterministic Safari-resource staging
  only, including repeated release-byte equality. Without `--smoke`, the runner
  installs fresh resources into real Safari and runs the shared input/capture
  contract. It requires an unlocked GUI, Safari automation and native website
  permission access; an existing enabled Nudge overlay blocks isolation rather
  than being switched off globally. Missing access fails, never green-skips.
  See [Safari guide](../docs/SAFARI.md).
- `node test/browser-parity.mjs --chromium --headless` — same shared contract in
  explicitly headless Chromium, side bridge 4822 and a fresh dual-stack page port.
  `NUDGE_PARITY_PAGE_PORT` optionally selects a fixed fixture port. Real pointer
  drag, keyboard, multi-select, draft, amend/withdraw and exact PNG/JPEG pixels.
  This is implementation verification, not Safari or native-app acceptance.
  If a default side port is occupied, set `NUDGE_PARITY_BRIDGE_PORT` and
  `NUDGE_PARITY_PAGE_PORT` to free isolated ports; leave the existing listener alone.
- `node test/run-browser-regression.mjs --headless` — serial isolated A/F/L/M/O/P/Q/U/N/X/Y/Z/I
  regression with native startup disabled before loading. Omit `--headless` for
  visible Chromium. Never run browser suites concurrently: focus and ports are
  shared. Per-suite logs and the exact staged resource digest are retained.
- `node test/run-portable-regression.mjs` — serial fast gate, protocol, lifecycle,
  hardening/brutal, ownership/opt-in/wake and resource smoke with retained logs.
  Do not run alongside browser suites; several side ports overlap.
- `node test/browser-coexistence.mjs --chromium-only --headless` — eight explicit
  Chromium-only multi-profile/tab, source-pixel and durable-worker-recovery
  checks. Missing worker-termination control fails. Two Chromium profiles do not
  establish Safari/Chrome coexistence.
- `node test/browser-coexistence.mjs` — real simultaneous Safari/Chromium lane,
  side ports 4821 (SafariDriver), 4823 (bridge), 5323 (fixture). It installs two
  separately hashed native-disabled test packages with accurate browser-family
  provenance. Four same-route tabs exercise distinct identities, shared
  history/owner choice, bidirectional inactive-source pixel proof and closed-source
  rejection. Requires an unlocked macOS GUI, Safari Remote Automation and
  Peekaboo website-permission/focus access. Existing enabled Safari Nudge overlays
  must be off before this isolated run; the runner does not change their global
  state. Explicit prerequisites exit 2; implementation/assertion failures exit 1.
  Current-candidate joint runtime acceptance remains unverified until this lane
  actually completes; it does not prove the full Safari/native release matrix.
- `node test/real-apps.mjs` — **Suite E (Real Apps)**, side port 4721: picks and
  prompts against md-pdf, estimate (ProseMirror) and media, started from this
  worktree on ports 5313/5315/5318. The edge cases the demo page cannot show.
  (maintainer-only: needs the maintainer's private apps; contributors run Suite A, D, F
  and the other self-contained suites)
- `node test/fixture-gauntlet.mjs` — **Suite F (Fixture Gauntlet)**, side port
  4722, static server 5320: third-party UI idioms from the internet, VENDORED
  under `test/fixtures/` (Flowbite/Tailwind components + TodoMVC React; sources +
  licenses in `fixtures/README.md`). Proves the picker against the wild, not just
  our own apps. Refetch fixtures deliberately, then re-run.
- `node test/origin-routing.mjs` — **Suite K (Origin routing)**, side port 4783:
  parallel localhosts route to their own agents — per-host ownership + stamping,
  per-client snapshot, reassign immutability, and REAL watchers waking only for
  their own host. Run after any ownership/watcher/hook change.
- `node test/toolbar-ux.mjs` — **Suite L (Toolbar & popover UX)**, side port 4785:
  the localhost is always a clean pill (never inline `:port`), only one popover
  open at a time, P/F tool hotkeys are tightly gated, reduced-motion is honoured,
  and the toolbar stays COMPLETELY inside the viewport — a shrinking viewport
  (docked DevTools) and the bar's own growth both. Run after any
  toolbar/popover/label/hotkey/placement change.
- `node test/page-inertness.mjs` — **Suite M (Page inertness)**, page server 5192:
  reaching for the toolbar must not dismiss the page's own UI — a near-miss click
  around the toolbar is absorbed (the "moat"), a genuine outside click still
  dismisses, and clicking a Nudge widget never leaks. Run after any host/overlay/
  pointer-events/moat change.
- `node test/escape-clear.mjs` — **Suite O (Escape clears marks)**, page server
  5194: Escape always wipes the current mark (highlight, Shift-outlines, lasso,
  composer) — including on pages that own the keyboard, and without stealing the
  key from the page's own dialog. Run after any keyboard/listener/mode change.
- `node test/multi-select.mjs` — **Suite P (Multi-selection)**, page server 5195:
  Shift+click collects elements into ONE mark from BOTH entry paths (Shift on the
  first click, or a plain pick extended afterwards), toggles off, keeps the typed
  text, and isn't eaten by the moat. Run after any pick/mode/moat change.
- `node test/reload-resilience.mjs` — **Suite Q (Reload resilience)**, page server
  5196, extension re-pointed to the DEAD port 4799: the dev server reloads the tab
  under the user's hands — toolbar, composer draft and Shift-collected set come back,
  a late-hydrating element is found again, and a mark whose element is gone keeps
  its frozen context instead of silently re-anchoring. Run after any change to the
  session snapshot, the pick context or the composer lifecycle.
- `node test/canvas-parts.mjs` — **Suite V (Canvas parts)**, side port 4784,
  page server 5199: a grid drawn on one canvas that scrolls its rows inside
  itself, its host marked `data-nudge-parts`. Hovering a cell highlights the
  cell, a click marks it and the nudge carries the part's id, label and text
  with the host's selector; after an internal scroll the nudge names where the
  cell is now; Shift collects several cells; a point without a part marks the
  element; only the declaring element is asked; the inbox file names the part.
  Run after any change to picking, the mark's context or the part contract.
- `node test/units-intents.mjs` — **Suite U (Declared send)**, side port 4796,
  page server 5197: a variant-bar fixture with re-rendered rounds, presses
  shielded at window capture and clicks stopped at the bar. A trusted click on
  the page's send button delivers the units selected across rounds, the
  intent, the text and the page's current unit, and reports back on the
  button; `data-nudge-send-label` names the intent; a scripted click, an empty
  choice and Nudge switched off send nothing; an element nudge carries the
  page context; the page hears its own nudges waiting and then done; a trusted
  click on `data-nudge-withdraw` pulls an open one back (a scripted click and a
  done nudge do not); a quiet page hides toolbar and toasts while sending, and
  the icon or P show the toolbar without switching Nudge off. Run after any
  change to the declared send, the payload, the page context, the status
  report or the toolbar toggle.
  U4 and U11 also check `groundworks-nudge status` after both toggles and a reload.
  A quiet page stays ready, sends and reports `active: true` while a regular
  page switched off in the same profile reports `active: false`.
- `node test/amend.mjs` — **Suite N (Amend)**, side port 4788: append-only
  follow-ups to an open nudge — original immutable + inbox mirror, order,
  resolved refuses (409), a REAL watcher re-wakes on the amendment, and the
  History "+ amend" UI round-trips. Run after any store/amend/watcher/queue change.
- `node test/cancel.mjs` — **Suite X (Withdrawal)**, side port 4791: the user pulls
  a nudge back with the queue ×. Proves delivery is real (so a × cancels RUNNING
  work), that the stop reaches the OWNING agent and only it, that the caller
  learns who was told, the marker trace (no prompt text), the list clearing, the
  WS-less file fallback, silence for an undelivered nudge, the pull path via the
  hook, and the real extension row + toast. Run after any change to
  delete/withdraw, the watcher channel, ownership routing, or the queue ×.
- `node test/capture-stall.mjs` — **Suite Y (Capture stall)**, side port 4795:
  replaces `captureVisibleTab` in the REAL service worker with a promise that
  never settles — what an attached debugger (BrowserTools MCP) does to it. Proves
  the overlay never depends on a screenshot: toolbar and composer survive a stuck
  capture, the nudge ships without the picture, the feed says so, and screenshots
  return once capture is healthy. Run after any change to captureRegion, sw.js
  capture handling, or the Freeform commit path.
- `node test/off-means-off.mjs` — **Suite Z (Off means off)**, side port 4786,
  page server 5201: the toolbar icon and the pill toolbar claim the same thing
  and must agree. Proves that the icon click hides the toolbar AND reports
  "inactive", that "off" survives a reload, a new tab and a second localhost
  origin, that a toggle switches every open tab live, and that an SPA navigation
  via `history.pushState` re-reports the state (Chrome resets icon and badge to
  grey on it). Run after any change to the toggle, `restoreSession`, the
  `nudgeOff` persistence or the icon wiring in sw.js.
- `node test/codex-live-wake.mjs <codex-acp dist/index.js>` — **Suite AB (Codex
  wakes)**, side port 4824, page 5324: the one suite with a real model. An idle
  Codex session starts a turn from a click on a declared send, resolves it and
  answers in the same conversation. Manual: it uses the signed-in account. Run
  after any change to `agent/codex-wake.mjs`, the wake path in `watch-nudges.mjs`
  or a Codex update. `NUDGE_TEST_TRACE=1` prints the agent's tool calls.
- `node test/cross-app.mjs` — **Suite J (Cross-App + Multi-Session)**, side port
  4792: nudges across the REAL apps at once (md-pdf, estimate, media, website) in
  four simultaneous tabs with four armed sessions and churning ownership — per-app
  binding, per-route isolation (no cross-app leak), concurrent interleaved creation
  under a heartbeat/resolve storm. Reuses running dev servers; skips unreachable.
  (maintainer-only: needs the maintainer's private apps; contributors run Suite A, D, F
  and the other self-contained suites)
- `node test/battletest.mjs` — **Suite I (Kidnap Battletest)**, side port 4793,
  static 5321: END-TO-END through the real extension — a nudge is set in a new app
  under one owner, then 4 attacker agents storm the bridge (heartbeats, /agent/owner
  grabs, stranger resolves, forged posts) trying to kidnap channel + nudge. Owner
  binding + captured context must not budge. The rock-solid proof.
- `node test/provenance.mjs` — **Suite H (Provenance)**, side port 4794: the
  bulletproof proof that a nudge's owning agent session is stamped at arrival and
  stays bound FOREVER — un-spoofable, un-kidnappable. Run after ANY change to
  owner stamping, the roster, or resolve.
- `node test/hook-optin.mjs` — **Suite G (Hook Opt-in Gate)**, side port 4797:
  proves the UserPromptSubmit hook stays SILENT in every session that did not arm
  through groundworks-nudge (its Agent id is not in the roster) — even with a full store and a
  live owner. Run after ANY hook change.
- `node test/wake-mode.mjs` — **Suite W (Wake mode: push vs pull)**, side port 4788:
  proves the wake mode travels watcher IDENTITY → roster → /.identity + WS snapshot +
  routes, defaults to pull when the flag is missing/invalid (no false auto-wake), and
  the real watcher carries `NUDGE_WAKE` through. Run after any change to the wake plumbing.
- `npm run test:ci` — fast units, the runtime-neutral Bridge/Watcher/CLI/Hook
  round trip and the idempotent Claude Code + Codex installer. Required in CI.
- `node test/latency-bench.mjs` — **Wake latency** (side port 4799): POST →
  watcher line, WS push vs fs fallback. Reference 2026-07-05: 2.1 ms vs 23.7 ms.
- `node test/bridge-hardening.mjs` — **Bridge hardening** (side port 4799): corrupt-store
  recovery (backup + seq floor from the inbox), owner-change broadcast, 413,
  atomic persist. Run alongside after EVERY bridge change.
- `node test/bridge-brutal.mjs` — **Suite D (Bridge Brutal)**, side port 4798:
  adversarial battery — the bridge must survive everything a hostile/buggy local
  client or a mangled disk can throw at it, and the identity surface must never
  lie. Run after ANY bridge/store/watcher change, together with the hardening
  suite. ~90 s (identity-truth legs wait on real freshness clocks).
- `node test/live-drill.mjs` — **Suite B**, live chain: REAL bridge, REAL global
  store, estimate app on :5185 + a throwaway generic app. Run before "releases"
  and after infra changes (bridge lifecycle, store, hooks). Writes `[TEST-…]`
  pins and cleans them up itself (never resets seq).
  (maintainer-only: needs the maintainer's private apps; contributors run Suite A, D, F
  and the other self-contained suites)
- **Suite C** — manual drills, each tied to a trigger ("run after X changed").

**Edge-case catalog:** `scenarios.md` — every bug/lesson with coverage status;
the backlog for new legs lives there (section "Building new legs").

**Standing rules**
- **Tests NEVER touch port 4700.** Every suite runs its own bridge on its own
  side port (A:4720 · E:4721 · D:4798 · hardening/bench:4799) and re-points the
  TEST browser's extension via `chrome.storage.local.nudgePort` (0.16.3). The
  live bridge keeps serving the user through every run. History: suites used to
  steal 4700 — the user's toolbar showed "Agent: suite-e" (2026-07-05, G-7).
- Suites verify their bridge by EXACT store path (`/.identity.store`), not by
  workspace dirname — two `/tmp` test stores look identical by dirname.
- Never reset the store seq; test pins carry a `[TEST-…]` prefix and are removed
  by id, evidence files included.
- The store is global and runtime-neutral. `/.identity.store` is authoritative;
  no Skill chooses a vendor home. Agent wiring is user-level, with native Claude
  Code and Codex Skill adapters plus the shared CLI.
- **Process hygiene.** Suites (and ad-hoc Playwright repros) that spawn a bridge
  or REAL watchers can leak them if a run is interrupted — a leaked watcher on a
  side port silently pollutes later runs (a ghost agent appears in the switcher).
  Clean up by SIDE PORT / test store, never blanket. **NEVER blanket-kill
  `watch-nudges` processes**: they are usually the user's REAL armed sessions
  heartbeating 4700 (2026-07-07 — a cleanup grep flagged the user's live watchers as
  "strays"). Before killing anything, check the live roster
  (`curl -s localhost:4700/.identity`) — if a name matches, it is real; leave it.
- **Test every affordance of an input, not one happy path.** A green submit test
  can hide a dead-end field: Suite N5 passed on ⌘↩ while the amend field was
  UNUSABLE for the user — no visible send button, and Shift+Enter (what the user pressed)
  was a newline, not send (2026-07-07). For any text input assert the FULL
  contract: the visible control (button) works, EACH key path a human tries
  (Enter, ⌘↩), the NEGATIVE (what must NOT submit — Shift+Enter → newline), and
  the POST-submit state (field clears/closes, no double-send). "It posts on ⌘↩"
  is not "a human can send it."
- **Reproduce page-interaction bugs against the REAL page, not from theory.** The
  toolbar-dismiss bugs only became clear by starting the actual site
  (the maintainer's private `website` app: `npm run start`, then trigger
  `.nav__cta`) and instrumenting what
  fired — the dismiss mechanism was NOT what the first guess assumed. Read the
  page's own dismiss code (e.g. `packages/ui/src/popover.ts`) to know the exact
  event + phase, THEN build a hermetic leg (Suite M) that replays that mechanism.

## Suite A — isolated, automated (e2e.mjs)

| # | Guards | Last |
|---|--------|------|
| A1 | **Report completeness (element)**: DOM-only — text, url, title, ua, viewport, unique selector, xpath, innerText, source hint, outerHTML, categorized styles, console incl. `[net]` ≥400. NO screenshot (element pins are DOM-only) | ✅ 2026-07-05 |
| A2 | **Capture accuracy** (dpr derived from bitmap÷viewport, not trusted) | ✅ 2026-07-05 |
| A3 | **Pick = mark**: element selection published on pick DOM-ONLY (no screenshot, no flicker), chip retarget updates it, Cancel keeps selection, creates NO pin | ✅ 2026-07-05 |
| A4 | **Prompt tracking**: badge counts this route's open prompts, clears on resolve; ONE NUMBER PILL per marked element while its prompt is open (0.20.0: readable nudge number = chat referent; 0.9.0: no popovers/threads, pill click opens the queue), pills gone after resolve/discard, hidden in evidence shots. Badge CLICK → queue popover (id · text · age, midnight style), closes on Escape/outside/empty. **Caret aligned to the badge (C-7); a row does NOT jitter on accordion toggle (C-6, dot/id hold their offset)** | ✅ 2026-07-09 |
| A5 | **Resolve (element)**: HTTP resolve → "pin_X done" chip, badge drops, NO after-shot (element = DOM-only). Freeform pins keep the before/after evidence loop (asserted in A6) | ✅ 2026-07-05 |
| A6 | **Freeform (region)**: stroke stored, centroid selector, AND a screenshot (only the Freeform tool captures) + resolve → after-shot evidence loop | ✅ 2026-07-05 |
| A7 | **SPA refilter**: hashchange/popstate refilter the badge (route = pathname+hash; query deliberately ignored) | ✅ 2026-07-05 |
| A8 | **Connection visibility / feedback feed** (CORE, see PRODUCT.md): every prompt answers in the top-right feed — "agent working" (send icon) / "saved — no agent" (clock) / "Bridge offline — queued" (alert) / "done" (check); connection loss + recovery land there too; chips are Lucide-iconed, max 4, self-fading. Texts asserted in A/B runs, look via design-shots | ✅ 2026-07-05 |
| A9 | **Multi-selection (Shift+click)**: two shift-clicks → selection carries `targets[]` (2 elements, DOM-only), the composer counts along, one transient outline per element; send → pin carries both targets (selector+xpath each), NO screenshot, outlines gone after send (fire-and-forget). Late re-check: element pins never gain an after-shot | ✅ 2026-07-05 |
| A10 | **Queue management (0.9.0)**: text-less prompt shows a speaking label ("Mark: 'innerText'" / N elements / selector); row × discards via DELETE (store + inbox + shots gone, feed chip "discarded"); dots lifecycle asserted (3 → 2 after discard) | ✅ 2026-07-05 |
| A12 | **State feedback 0.12.0**: dot GREEN on agentLive (suite heartbeat), amber otherwise; badge counts only OPEN, disappears at 0; done history in the queue popover (q-div "Done", row with a green check, resolvedAt age) | ✅ 2026-07-05 |
| A11 | **Hardening 0.10.0 / Composer submit 0.20.0**: CORS boundary (foreign origin → no CORS headers, localhost reflected); empty send = NUMBERED MARK (pin without text, "nudge_X marked" chip, number pill on the element — reverses the 0.10.0 rule); Enter sends / Shift+Enter = newline (does NOT send); click convention (a plain click resets multi to single, only ⇧ collects); real isolated agent setup as the closing leg: all Skill/hook copies must exist and match the checkout exactly | ✅ 2026-07-09; isolated setup expanded 2026-09-13 |
| A13 | **Status hint 0.21.3**: clicking the status dot opens a state popover (green push owner → "Agent active"), caret aligned to the dot, closes on Escape — the dot explains itself but does NOT arm/wake from the browser | ✅ 2026-07-21 |

| A14 | **Slow delivery acceptance**: block the actual content-script POST, accept two prompts durably before server commit with bounded composer feedback, then verify exact-once FIFO delivery and removal from the durable queue | ✅ 2026-10-03; headless Chromium |
| A15 | **Silent queue worker**: the submit RPC never answers; the composer posts the same idempotent payload to the bridge after 5 s, closes, and exactly one nudge is stored | ✅ 2026-10-03; headless Chromium |

**Toolbar chrome geometry (2026-07-06):** Suite A also locks in the popover
carets (queue → badge, Switch-session → its label, C-7), the accordion no-jitter
(C-6) and the feed sitting under the toolbar (C-8, Δleft<3/Δtop 2–20). Full
catalog in `scenarios.md` groups C/D/F.

## Suite B — live chain, automated (live-drill.mjs)

| # | Guards | Last |
|---|--------|------|
| B1 | **Bidirectional, click-only**: pick on :5185 → `/selection` fresh in <10 s AND the user-level hook surfaces CURRENT MARK (what a Zed agent sees on the next message) | ✅ 2026-07-05 |
| B2 | **Rapid-fire queue**: 3 prompts in quick succession → ids strictly monotonic, arrival order = send order, badge +3; watcher wakes arrive in order (observed live in the agent session, 3× on 2026-07-05) | ✅ 2026-07-05 |
| B3 | **Resolve loop on the live page**: feed chip + evidence against the real store | ✅ 2026-07-05 |
| B4 | **Generic web app**: framework-free static page (python http.server) — pick, selection, prompt land identically. Nudge is app-agnostic | ✅ 2026-07-05 |
| B5 | **Self-healing**: kill the bridge → content script reports → SW `connectNative` → native host revives it detached (~8 s). Playwright needs the host manifest in `<user-data-dir>/NativeMessagingHosts` (script handles it) | ✅ 2026-07-05 |

## Suite D — Bridge Brutal (bridge-brutal.mjs)

The bridge's own protocol. Two contracts, tested adversarially:

**1. Survival.** The bridge NEVER dies and NEVER blocks, whatever arrives on
the port or sits on disk. A bridge that "survives" by crashing fails the leg —
every leg re-asserts process liveness.

**2. Identity truth.** The extension UI always shows WHICH agent is connected,
via text and indicators, and that display can never lie:
- `/.identity` + every WS snapshot carry `agentLabel`, `agentLive` and the full
  roster (`agents[]`, exactly ONE `owner:true`).
- Every ownership/label/liveness change is PUSHED to all tabs (no polling).
- A dead owner falls over to the next fresh session in ≤ 17 s (12 s freshness
  + 5 s sweep); its roster entry vanishes on the same clock.
- Total silence (no watcher) goes dark honestly: `agentLive:false`,
  `agentLabel:null` pushed in ≤ 15 s. Green never lies.
- UI side (toolbar label, status tooltip, dropdown owner row) is asserted in
  Suite A; D5 proves the bridge feed those surfaces draw from.

Threat model (accepted, documented): the port binds 127.0.0.1 only (D13) and
CORS is localhost-only (Suite A), but any LOCAL process of the same user can
POST heartbeats/pins — the machine boundary is the trust boundary. Single-user
machine by design; no auth inside it.

| # | Attack | Last |
|---|--------|------|
| D1 | **Store shape fuzz**: 6 valid-JSON-wrong-shape stores (`null`, `[]`, string, number, pins-not-array, seq-not-finite) → bridge serves, backup written, seq floor holds. Pre-0.11.0 these CRASHED the bridge at startup (native host would crash-loop it) | ✅ 2026-07-05 |
| D2 | **Path traversal + method abuse**: 11 traversal attempts on /shots, /comments, /demo (`..`, `%2F`, `%00`, `//etc/passwd`) leak nothing; PUT/PATCH/HEAD/TRACE create nothing; legit shot still served | ✅ 2026-07-05 |
| D3 | **Payload fuzz** on /comments: `__proto__`/constructor pollution, 60k-deep nesting, wrong-typed fields, 5000 targets, 2 MB outerHTML, 1 MB url, console flood, annotation bomb, garbage screenshot → all capped (store ≤ 10 kB after 12 hostile bodies), never a crash | ✅ 2026-07-05 |
| D4 | **Heartbeat fuzz**: 7 malformed identities → 400 (typed: pid/since must be finite numbers); huge identity fields → capped in roster (label 60, session 128, project/branch 60, host 20, firstMsg 90); 6 MB heartbeat → 413 | ✅ 2026-07-05 |
| D5 | **IDENTITY TRUTH** (the core contract, see above): takeover pushed, manual choice sticky + pushed, dead owner → fallback pushed in 12 s, dead entry gone from roster, silence → dark in 12.5 s, ≤ 1 owner in every frame ever pushed | ✅ 2026-07-05 |
| D6 | **WS abuse**: 30 clients, garbage/binary frames, 200 kB hello, fake agent hello → hello url capped, agent not counted as tab, broadcast still reaches everyone | ✅ 2026-07-05 |
| D7 | **Concurrency storm**: 100 parallel POSTs → 100 unique monotonic ids, store parses; resolve×delete races answer 200/404 (never 5xx/crash); 50 parallel selection posts | ✅ 2026-07-05 |
| D8 | **Restart-storm durability**: 5× SIGKILL mid-traffic → every 201-acked pin survives (atomic rename), no tmp residue | ✅ 2026-07-05 |
| D9 | **Hostile sockets**: half-open POST (claimed 500 kB, sent 10 B, held open) blocks nobody; raw garbage bytes on the port shrugged off | ✅ 2026-07-05 |
| D10 | **Oversize artillery**: 6 MB body → 413; lying Content-Length survived | ✅ 2026-07-05 |
| D11 | **Owner endpoint abuse**: string pid → 404 (strict typing), unknown pid → 404, garbage → 400, valid → 200 | ✅ 2026-07-05 |
| D12 | **Snapshot diet under history**: 60 pins / 50 resolved → WS snapshot ships ≤ 40 done, HTTP keeps full history | ✅ 2026-07-05 |
| D13 | **Bind surface**: LAN IP refused, 127.0.0.1 only | ✅ 2026-07-05 |
| D14 | **Watcher resilience**: armed before the bridge exists → registers as soon as it comes up (retry loops) | ✅ 2026-07-05 |

## Suite E — Real Apps (real-apps.mjs)

The demo page proves mechanics; the real apps prove the product. Apps start
from this worktree on side ports (5313 md-pdf · 5315 estimate · 5318 media).

| # | Guards | Last |
|---|--------|------|
| E1 | **md-pdf**: pick on the dropzone (DOM-only, innermost element inside the card); load a REAL document (dynamic file input → filechooser, staging step, "Generate document") and pick inside the PagedJS print preview | ✅ 2026-07-05 |
| E4 | **Input hygiene on a real form**: typed values NEVER reach element-owned channels (innerText/outerHTML/styles/targets/selector/xpath) — DOM properties are not serialized. Page-owned surfaces (title/url) carry what the page puts there: md-pdf reflects the document-title field into document.title — the app's exposure, reported faithfully | ✅ 2026-07-05 |
| E2 | **estimate/ProseMirror — the A-2 case**: open a real document, pick a paragraph, DETACH the node before send (clone+replace = PM re-render) → pick-time rect + selector survive via the fallback chain. Library data comes through vite's proxy from the worker (:8787) — if that backend is down the leg SKIPS honestly instead of reddening the suite | ✅ 2026-07-05 |
| E3 | **media grid**: picked thumb in a grid of near-identical cards yields a UNIQUE selector pointing at the right card; shift-multi across two cards (first click already with ⇧ — A-7 convention) | ✅ 2026-07-05 |
| E5 | **Cross-app queue truth**: open pins on md-pdf AND media → each tab's count shows only its own route | ✅ 2026-07-05 |

## Suite F — Fixture Gauntlet (fixture-gauntlet.mjs)

Third-party pages from the internet, vendored so runs are hermetic. Suite E
proves OUR apps; Suite F proves the wild — the Tailwind/Flowbite idioms and
re-render frameworks production UIs are actually built from. Two real extension
bugs surfaced here (see run log 2026-07-05).

| # | Guards | Last |
|---|--------|------|
| F1 | **Flowbite modal (A-8 in the wild)**: modal with a backdrop outside-close survives the toolbar click AND an in-modal pick — the exact "Release final version?" trap, now against real Flowbite JS | ✅ 2026-07-05 |
| F2 | **Dropdown / anchor**: pick a menu item (an `<a href>`) → selector captured, the href is NOT followed, the page does not navigate (trailing-click suppression) | ✅ 2026-07-05 |
| F3 | **Scroll + near-identical table**: deep pick after scrolling has a viewport-relative rect; row 35 of 40 near-identical rows is uniquely addressed (right INV number) | ✅ 2026-07-05 |
| F4 | **CSS-transformed parent**: element under `scale()+rotate()` → selection rect equals the VISUAL box (getBoundingClientRect) within 2 px | ✅ 2026-07-05 |
| F5 | **Shadow DOM**: click into a closed-ish web component retargets to the HOST element (documented boundary — the picker addresses the host, not the shadow internals) | ✅ 2026-07-05 |
| F6 | **z-index 9999 toast**: an aggressive page z-index cannot cover the picker; the toast is pickable with its innerText | ✅ 2026-07-05 |
| F7 | **TodoMVC React re-render**: pick a todo, toggle another (React rebuilds the keyed list) between pick and send → selector, rect and innerText all survive | ✅ 2026-07-05 |

## Suite G — Hook Opt-in Gate (hook-optin.mjs)

The immanent guarantee the user asked for: a session becomes Nudge-aware ONLY by
the user's hand (invoking groundworks-nudge, which arms a watcher → its Agent id enters the
roster). The UserPromptSubmit hook runs in EVERY session but reveals Nudge
context only to roster members; everyone else is silent. The SessionStart hook
injects nothing at all any more (it only ensures the bridge is up).

| # | Guards | Last |
|---|--------|------|
| G1 | **Foreign session → total silence**: a session id NOT in the roster gets NO output, even with an open pin, a fresh selection, a live owner in the store — and even when its prompt REFERENCES a nudge ("Nudge 1"), the 0.20.0 reference pull must not pierce the gate | ✅ 2026-07-09 |
| G2 | **No Agent id → silence**: a session without a normalized identity cannot prove participation → nothing | ✅ 2026-08-28 |
| G3 | **Armed session → full context**: the roster-member session sees status (owner label), current mark, and the referenceable open list ("Open nudges" — id · gist · route) | ✅ 2026-07-09 |
| G3b | **Reference pull (0.20.0)**: "Nudge 1" in the armed session's prompt injects that nudge's full context (`REFERENCED nudge_1` + text); an unknown id is named as missing ("Nudge 7: not in store"), never invented | ✅ 2026-07-09 |
| G4 | **Disarm returns to silence**: when a session's watcher stops and it ages out of the roster, even the same id goes silent again | ✅ 2026-07-09 |

## Suite H — Provenance (provenance.mjs)

The **Nudge History** (the badge-click popover: open nudges + a DONE history,
each row naming its agent) rests on one contract the user leans the bridge's
robustness on: **once a nudge is created it stays bound to the agent session
that owned the channel at that instant — forever, and no other process or agent
can kidnap it.** Bulletproofed here from every angle.

| # | Attack on the binding | Last |
|---|-----------------------|------|
| H1 | **Client spoof**: a forged `owner` in the POST body (object/string/array) is IGNORED — owner is a separate server-decided arg, never read from the payload | ✅ 2026-07-05 |
| H2 | **Heartbeat owner switch**: newer session takes the channel → existing nudge keeps its owner | ✅ 2026-07-05 |
| H3 | **Dropdown pick** (`/agent/owner`): the user re-chooses the channel owner → existing nudges unchanged, only NEW ones take the chosen owner | ✅ 2026-07-05 |
| H4 | **Resolve by a stranger**: B resolves an A-owned nudge → stays A | ✅ 2026-07-05 |
| H5 | **Double/triple resolve**: idempotent, owner never drifts | ✅ 2026-07-05 |
| H6 | **SIGKILL + restart**: owner is persisted (store.json), survives a crash | ✅ 2026-07-05 |
| H7 | **Offline nudge**: created with no channel owner → attributed to the RESOLVER; then immutable against a later owner | ✅ 2026-07-05 |
| H8 | **Bounded stamp**: a 5000-char roster label is capped to 60 — a hostile session can't bloat pins | ✅ 2026-07-05 |
| H9 | **Discard + no id reuse**: DELETE removes the nudge entirely; ids never reused → a new nudge can't inherit a dead binding | ✅ 2026-07-05 |
| H10 | **Concurrency**: 30 parallel creates under one owner all stamp it, ids unique | ✅ 2026-07-05 |
| H11 | **Projection parity**: owner present + consistent in the HTTP summary (label) and the WS snapshot (object) | ✅ 2026-07-05 |

Display side (that the History SHOWS the owner per row) is asserted in Suite A
("badge queue popover … owner shown").

## Suite I — Kidnap Battletest (battletest.mjs)

The Nudge History binding proven through the FULL stack, adversarially. A nudge
is created in a new app (Tailwind Gauntlet fixture) through the real extension
while Owner-Alpha holds the channel; then 4 attacker agents storm the bridge for
5 s trying to steal both the channel and that nudge.

| # | Guards | Last |
|---|--------|------|
| I1 | Nudge set via the real browser UI is owned by Owner-Alpha; the captured context (selector→#g-brand, xpath, innerText, url) is correct | ✅ 2026-07-05 |
| I2 | **Kidnap storm**: ~84 rounds × 4 agents × 5 attack types (newest-wins heartbeats, /agent/owner grabs, stranger resolve, forged-owner post, bogus mutate) → owner + captured context never budge (asserted every round) | ✅ 2026-07-05 |
| I3 | Channel ownership IS reassignable (a kidnapper can become channel owner), but each nudge keeps ITS owner: old stays Alpha, a new nudge belongs to the new owner | ✅ 2026-07-05 |
| I4 | The Nudge History UI shows each nudge's true per-row owner even when the header/channel owner is now a kidnapper | ✅ 2026-07-05 |
| I5 | The inbox file an agent reads carries the owning agent + captured selector + url — no kidnapper can claim the forwarded context | ✅ 2026-07-05 |

## Suite J — Cross-App + Multi-Session (cross-app.mjs)

The whole system under realistic load: four real apps open at once, four agent
sessions armed in parallel, ownership churning — the user's "several sessions
at once". Uses whatever dev servers are running (md-pdf :5313, estimate
:5315, media :5318, website :4321); skips an app that isn't up.

| # | Guards | Last |
|---|--------|------|
| J1 | One nudge on EACH app, each created while a DIFFERENT session owned the channel → each bound to its own session; context captured on the real DOM | ✅ 2026-07-05 (4/4 apps) |
| J2 | **Per-route isolation**: each tab's badge + History show ONLY that app's nudge with its own owner — no cross-app leakage | ✅ 2026-07-05 |
| J3 | **Concurrent storm**: interleaved creation across all tabs under rotating ownership + a heartbeat/stranger-resolve storm → every nudge correctly attributed, ids strictly monotonic, none lost | ✅ 2026-07-05 |
| J4 | After the churn, each tab's Nudge History is still route-correct with the right per-row owners | ✅ 2026-07-05 |

## Suite K — Origin routing (origin-routing.mjs)

The multi-localhost model (the user opens many worktrees, each its own dev server;
a nudge on a localhost must reach THAT worktree's agent, not a single global
owner). Ownership is per-host; nothing assigned = old single-owner behaviour.

| # | Guards | Last |
|---|--------|------|
| K1 | Per-host routing: nudges on :5185/:5186 stamp their host's agent; an unassigned host falls back to the newest agent | ✅ 2026-07-07 |
| K2 | Per-client snapshot: each tab sees the owner of ITS host (5185→A, 5186→B) | ✅ 2026-07-07 |
| K3 | Reassign a host to another agent → existing nudges keep their owner, new ones take the new agent | ✅ 2026-07-07 |
| K4 | **Two REAL watcher processes each wake ONLY for their own host** (A←5185, B←5186, no cross-wake) — the payoff | ✅ 2026-07-07 |
| K5 | `/.identity.routes` maps every open localhost tab → its owner {label, session} and flags `viaFallback`; `127.0.0.1:X` folds into `localhost:X` (one host, one owner) | ✅ 2026-07-08 |
| K6 | **`viaFallback` tells the truth when the picked agent dies**: the flag flips the moment the pick leaves the fresh window (derived from actual resolution) — a `has(host)` check lied for up to ~17 s until the sweep | ✅ 2026-07-08 |
| K7 | Named `.localhost` worktrees sharing one proxy port keep separate owners; two real watchers receive only their own host's prompts | ✅ 2026-10-13 |

## Suite W — Wake mode: push vs pull (wake-mode.mjs)

Push-capable runtimes can start the Agent, while pull runtimes wait for the next
prompt. The editor does not decide that capability. The green icon must not imply "comes automatically" for a pull
owner — so the mode has to travel to the extension. Own bridge on 4788, no browser.

| # | Guards | Last |
|---|--------|------|
| W1 | `/.identity.agents[]` carry each session's `wake` (push + pull side by side) | ✅ 2026-07-21 |
| W2 | Global `agentWake` follows the queried host's owner (`?host=` → that owner's mode) | ✅ 2026-07-21 |
| W3 | The tab learns its owner's mode: WS snapshot `agentWake` + `/.identity.routes[].owner.wake` scoped to the tab's host | ✅ 2026-07-21 |
| W4 | **Missing/invalid `wake` defaults to pull** regardless of Runtime or editor — never a false auto-wake | ✅ 2026-08-28 |
| W5 | The **real** `watch-nudges.mjs` carries `NUDGE_WAKE=pull` end-to-end into the roster | ✅ 2026-07-21 |

## Suite L — Toolbar & popover UX (toolbar-ux.mjs)

Locks in the toolbar/popover polish (2026-07-07) so a later refactor can't break
it silently. Own bridge on 4785, own page server on 5196; two sessions armed
with port-suffixed labels in the user's style ("Estimate Templates :5175").

| # | Guards | Last |
|---|--------|------|
| L1 | Localhost is a pill on the switcher rows + the toolbar name is clean; no row shows an inline `:port` | ✅ 2026-07-07 |
| L2 | Connection feed chip ("Agent: …") shows a clean name + a localhost pill, never an inline `:port` | ✅ 2026-07-07 |
| L3 | Only one popover open at a time — Nudge History ↔ Switch-session are mutually exclusive | ✅ 2026-07-07 |
| L4 | P/F hotkeys switch tools when the overlay is active, and are suppressed while typing in a page field | ✅ 2026-07-07 |
| L5 | `prefers-reduced-motion: reduce` collapses the overlay's transitions (no gliding highlight / spinning clock) | ✅ 2026-07-07 |
| L6 | An orphaned tab (extension reload) shows the ⌘R hint pill instead of the toolbar vanishing silently; click dismisses (plain DOM — chrome.* is dead there) | ✅ 2026-07-31 |
| L7 | The toolbar stays completely inside the viewport — when the viewport shrinks under it (docked DevTools) AND when the bar grows on its own with no resize event (longer session label) — and returns to the dropped spot once the room is back | ✅ 2026-07-31 |
| L8 | Wait for the restored label and resized layout, then require a real grip drag to the bottom edge before asserting queue flip, live growth, real wheel scrolling and narrow-window containment | See retained run evidence; Chromium implementation only |
| L9 | An already open status explanation updates when the bridge disconnects | See retained run evidence; Chromium implementation only |
| L10 | Expanded prompt spans the row below stable metadata, preserves paragraphs and collapses to its original height | Passed 2026-09-17; headless Chromium |

## Suite M — Page inertness (page-inertness.mjs)

The Nudge overlay is a full-screen `pointer-events:none` host over the page, so a
click that MISSES the toolbar falls through. On a page whose modal uses a
backdrop that hides on outside-click (roots' RequestPopover), that means
reaching for the toolbar dismissed the page's popover (2026-07-07, user report). Fixed
with a thin "moat": near-miss clicks around visible Nudge chrome are absorbed at
window-capture (idle/composing only — picking/drawing need page clicks). A second
leak: dropdowns that detect outside-clicks with a document CAPTURE-phase
pointerdown (roots' own `@roots/ui` `actionMenu`) fire before the host
bubble-stop, so a widget click retargeted to the host closed them. Fixed by
swallowing a genuine widget hit's pointerdown at window-capture — our controls
act on `click`; grip/draw/composer keep their own pointerdown.

| # | Guards | Last |
|---|--------|------|
| M1 | A near-miss click (≤12px) around the toolbar is absorbed — the page's modal survives | ✅ 2026-07-07 |
| M2 | A genuine outside click (far from the toolbar) still dismisses the modal — the moat stays tight | ✅ 2026-07-07 |
| M3 | Clicking a Nudge widget (Pick) never leaks to the page | ✅ 2026-07-07 |
| M4 | A document capture-phase pointerdown dropdown (à la @roots/ui `actionMenu`) stays open when reaching for the toolbar, and Pick still activates | ✅ 2026-07-07 |
| M5 | The widget-pointerdown swallow left our own controls intact (composer typing + grip drag) | ✅ 2026-07-07 |

**Dismiss-mechanism checklist** — page UI closes on "outside interaction" in
several ways; each is its own leak against a full-screen `pointer-events:none`
overlay. Cover the space, don't chase bugs one at a time. When a NEW page pattern
dismisses a control on toolbar contact, first identify which row it is:

| Mechanism | How it dismisses | Covered |
|---|---|---|
| Backdrop element, `click`/bubble → hide | near-miss falls THROUGH to the backdrop | M1–M3 (moat) |
| `document` **capture-phase** pointerdown/mousedown, `contains(target)` check | widget click retargets to host = "outside" | M4 (window-capture swallow) |
| `document` **bubble-phase** click/pointerdown | widget click bubbles to document | host bubble-stop (Suite A #4) |
| Native Popover API light-dismiss (`popover` attr) | browser-internal on pointerdown | ⬜ untested frontier |
| `<dialog>` / `::backdrop` | backdrop click / Esc | ⬜ untested frontier |
| `focusout` / `blur` (focus leaves the widget) | focus moves into the overlay | ⬜ untested frontier |

Note the two orthogonal axes: **event** (pointerdown vs mousedown vs click) ×
**phase** (capture vs bubble). Our defence has to hold on all of them; the
window-capture swallow is the only hop that beats a page's capture-phase listener
(registration order can't be won on `document`). Any change to the swallow MUST
keep grip/draw/composer exempt (M5) — they need their own pointerdown.

## Suite O — Escape clears marks (escape-clear.mjs)

The keyboard half of Suite M's lesson (2026-07-29, user report: "when I press Escape,
the marks should disappear again"). Escape was handled on `document`
capture; dialog/dropdown libraries (Radix, Headless UI, `@roots/ui`) handle it on
**window** capture and stop propagation while their layer is open, so the key
never reached Nudge — Esc silently stopped clearing the pick and P/F stopped
switching tools, on exactly the real apps Nudge is for. Moved to window capture,
the first hop. Hermetic: own page server on 5194, no bridge (the pill renders
offline).

| # | Guards | Last |
|---|--------|------|
| O1 | Single pick: Escape clears the highlight and closes the composer | ✅ 2026-07-29 |
| O2 | Shift multi-selection: Escape removes every outline | ✅ 2026-07-29 |
| O3 | Lasso: Escape clears the stroke | ✅ 2026-07-29 |
| O4 | A page that eats Escape at **window capture** can't blind Nudge — marks still clear | ✅ 2026-07-29 |
| O5 | Same at document capture (a page listener on the SAME node can't suppress us — `stopImmediatePropagation` does not cross into the isolated world) | ✅ 2026-07-29 |
| O6 | P/F ride the same listener and still switch tools when the page owns the keyboard | ✅ 2026-07-29 |
| O7 | Propagation-neutral: Escape disarms the tool AND still reaches the page's own dialog | ✅ 2026-07-29 |

Two asymmetries worth keeping straight, both proven here: across **nodes** a page
listener one hop earlier wins (O4 — the only fix is to move up, exactly like the
moat), while on the **same node** it cannot touch us (O5 — isolated worlds).
And Escape is deliberately NOT swallowed (O7), except while the composer textarea
has focus — there the keystroke was aimed at Nudge, so `ta`'s target-phase
`stopPropagation` keeps it.

## Suite P — Multi-selection (multi-select.mjs)

Shift+click collects several elements into ONE mark/prompt ("swap these
two"). It worked or didn't depending on how the selection STARTED (2026-07-29,
user report: "not reliable"): Shift on the very first click restored
`mode = 'picking'` and kept collecting; a plain click first left `mode` at
`'composing'`, and `onClick` dropped every later click at its first line. Second
half of the same report: the composer opens BESIDE the mark, so the next element
often sits inside the moat's 12px near-miss margin and the click was absorbed —
the moat now lets a Shift+click through while extending (nobody reaches for the
toolbar with Shift held). Hermetic: own page server on 5195, no bridge.

| # | Guards | Last |
|---|--------|------|
| P1 | Shift held from the very first click collects 2 elements | ✅ 2026-07-29 |
| P2 | A plain pick extended by Shift+click collects 2 — meta names the count, layer chips hide | ✅ 2026-07-29 |
| P3 | A third Shift+click extends the same set | ✅ 2026-07-29 |
| P4 | Shift+click on a collected element toggles it back off | ✅ 2026-07-29 |
| P5 | Already-typed composer text survives extending (no composer reset) | ✅ 2026-07-29 |
| P6 | A plain click resets the multi set back to one element | ✅ 2026-07-29 |
| P7 | A deliberate Shift+click right beside the composer isn't eaten by the moat | ✅ 2026-07-29 |
| P8 | A lasso region stays a region — Shift+click doesn't fold elements into it | ✅ 2026-07-29 |

The lesson for new interaction legs: cover both ENTRY PATHS, not just the state.
Suite A tested multi-selection and passed for months — it only ever entered via
Shift-on-first-click, the path that happened to work.

## Suite Q — Reload resilience (reload-resilience.mjs)

The agent edits code while the user is mid-thought; the dev server reloads the tab
and the content script dies with the half-written nudge inside it (2026-07-29,
user report: "I'm losing what I was about to do right now"). A content script
cannot survive a navigation, so the working state is snapshotted into
sessionStorage (per tab, per origin) and rebuilt on the next load. The contract
under test is asymmetric on purpose: the TEXT always comes back, the DOM anchor
only if the app renders that element again. Hermetic: own page server on 5196,
extension re-pointed to the dead port 4799 (no fetch can reach the live bridge).

| # | Guards | Last |
|---|--------|------|
| Q1 | Composer draft + target survive a page reload | ✅ 2026-07-29 |
| Q2 | The restored mark snaps back onto its live element (highlight within 3px) | ✅ 2026-07-29 |
| Q3 | An element rendered ~1s after load is found inside the retry window | ✅ 2026-07-29 |
| Q4 | Element gone for good: text kept, anchor honestly reported ("element gone") | ✅ 2026-07-29 |
| Q5 | Such a mark still SENDS (frozen context, queued offline, no crash) | ✅ 2026-07-29 |
| Q6 | Escape before the reload leaves nothing to restore (no zombie draft) | ✅ 2026-07-29 |
| Q7 | A Shift-collected set of elements survives the reload | ✅ 2026-07-29 |
| Q8 | Real extension-storage quota failure preserves a sendable draft after quota recovery and reload | ✅ 2026-09-17 |
| Q9 | Lost queue acknowledgement replays the same submission after reload without a duplicate | ✅ 2026-09-17 |
| Q10 | Malformed page-console events cannot leave Send disabled or prevent queue submission | ✅ 2026-09-17 |
| Q11 | Single-element highlight and composer follow real page scrolling; draft, selection, focus and disabled Send state survive | ✅ 2026-10-03 |
| Q12 | Nested scrolling and responsive viewport changes refresh both anchor positions | ✅ 2026-10-03 |
| Q13 | Scrolling after element removal hides the stale highlight, preserves the draft and never revives a cancelled composer | ✅ 2026-10-03 |
| Q15 | Real context-header drags recover clipped region/element composers; release/blur, focus/caret, pending Send, page isolation, scroll/reload position, viewport containment and Send/Cancel remain correct | Automated by [Suite Q Q15](reload-resilience.mjs); real-browser acceptance is separate |
| Q14 | Freeform follows nested/page scrolling; persisted capture rectangle and stroke agree, and reload retains region geometry | ✅ 2026-10-03 |
| Q17 | Arrow alignment after bottom-edge clamping, growing/shrinking drafts and left/right placement | ✅ 2026-10-03 (headless Chromium; 100px before, 0px after) |
| Q16 | Changed tab identity and transient retry-storage read failure recover the exact original submission without duplicates | ✅ 2026-10-03 |

Q4 earned its place on the first run: the mark on `#alpha` did not report a lost
anchor — it had silently re-anchored onto `#beta`, because the structural xpath
is POSITIONAL and `/div[1]` simply resolves to whoever moved up. A stranger under
the composer's tip is worse than an honest "element gone", so the xpath fallback
now has to prove identity (tag, id, and — idless — the visible text).

## Suite N — Amend (amend.mjs)

Append-only follow-ups (0.19.0). The user sends a nudge, then wants to add one more
thought to the SAME nudge. Original text is immutable (provenance); amendments
accrue in `amendments`. `POST /comments/:id/amend {text}`.

| # | Guards | Last |
|---|--------|------|
| N1 | An open nudge takes a follow-up: original immutable, stored with timestamp, inbox mirror carries original + amendment | ✅ 2026-07-07 |
| N2 | Multiple follow-ups accrue in order; an empty/whitespace follow-up is rejected (400) | ✅ 2026-07-07 |
| N3 | A resolved nudge refuses a follow-up (409, no re-open); unknown id is 404 | ✅ 2026-07-07 |
| N4 | **A REAL watcher wakes on the fresh nudge AND re-wakes on the amendment** (the owning agent sees the follow-up) | ✅ 2026-07-07 |
| N5 | History "+ amend" round-trips (via the send button): follow-up reaches the store, the "+N" badge shows, AND its text is readable under the expanded row | ✅ 2026-07-07 |
| N6 | Submit contract: **Enter sends, Shift+Enter is a newline (not send), the field clears after a send** — N5 alone was green while the field was unsendable (no button, ⌘↩-only) | ✅ 2026-07-07 |

## Suite C — manual drills (trigger-bound)

| # | Drill | Trigger | Last |
|---|-------|---------|------|
| C1 | Capture at Chrome zoom 80/150 % on Retina — crop still centred | after sw.js capture changes | ⬜ |
| C2 | **Offline queue**: bridge down → send → "Bridge offline — queued" toast, parked in chrome.storage; bridge back → auto-flush "✓ n resent". Backoff caps at 8 s; tab return reconnects immediately | after connection-logic changes | ⬜ |
| C3 | **Dev auto-reload** (known caveat: fails under Playwright's --load-extension; real "Load unpacked" only) | after extension file-watch changes | ⚠️ standing |
| C4 | **Security boundary**: 127.0.0.1-only bind (LAN curl refused); no secrets in store; overlay never captures itself | quarterly / before team rollout | ⬜ |
| C5 | **Status truth (agentLive)**: no watcher → amber; armed → green ≤5 s; watcher killed → amber ≤15 s; bridge killed → red. Green must never lie | after heartbeat/status changes | partly ✅ (flips observed live 2026-07-04/05) |
| C6 | **Overlay perf** on a heavy TipTap doc: no hover lag (fastPath), glide stays smooth | after picker changes | ⬜ |
| C7 | **Foreign-project Agent**: install the global adapter, invoke `groundworks-nudge`, then prove a prompt round trip outside this repository | after wiring changes | ⬜ (neutral CLI + installer automated ✅ 2026-08-28) |
| C8 | **Real-Chrome self-heal**: kill bridge with only the user's Chrome running → circle red → green again without any agent/terminal | after native-host changes | ⬜ (Chromium-automated ✅ = B5) |

## Removed (2026-07-05 architecture pass)

- **MCP surface** (`bridge/mcp.mjs`, `test/mcp-smoke.mjs`, deps `zod` +
  `@modelcontextprotocol/sdk`, env flag `PIN_HTTP_ONLY`): unused since the
  global wiring — HTTP + files carry the full cycle. Bridge dep = `ws` only.
- **Python watcher** (`watch-nudges.py`) → `watch-nudges.mjs`: one runtime (node),
  and EVENT-DRIVEN via fs.watch — wake latency ms instead of the old 1 s poll
  (fallback poll 5 s stays for dropped watch events).
- Historic T8 (multi-process store freshness): the mtime-guarded cache + id
  collision guard remain in the code; the two-bridge scenario is rare since the
  native host owns the lifecycle. Re-add a drill only if multi-bridge returns.

## Run log

- **2026-07-31 — Toolbar always fully visible (0.24.2): Suite L 7/7 (L7 NEW),
  plus M · Q · Y · A all green.** The bug came in as a screenshot: DevTools
  docked right, the toolbar cut off at the panel edge. Two causes, one of them
  invisible to any resize handler — the bar GROWS when the session label / id /
  host pill / badge land on a WS frame long after it was placed. L7 reproduces
  both and fails against the old placement code at `right 726` in a `700` wide
  viewport. Second finding while writing it: clamping used to overwrite the
  remembered position, so a narrow viewport cost the drop spot permanently
  (old code, step 3: dropped at 409, back at 139).

- **2026-07-29 — Reload resilience (0.22.0): Suite Q 7/7 NEW, plus A · L · M · N
  · O · P all green** (they cover everything the change touched: pick context,
  composer lifecycle, moat, amend field, selection publishing). Finding on the
  first Q run, fixed before landing: the xpath re-locator re-anchored a mark onto
  the neighbouring element instead of reporting the loss (see Suite Q). Second
  finding, from reading the capture path while wiring the snapshot: `captureRegion`
  hid the composer and never restored it — the bridge-triggered after-shot could
  therefore make the user's OPEN input field vanish mid-sentence whenever some other
  nudge on the page got resolved.

- **2026-07-05 — Multi-selection (0.8.0): Suite A 9/9 + Suite B 5/5.** Two
  findings fixed on the way: (1) the WS-snapshot "evidence backlog" path still
  captured after-shots for ELEMENT pins (predates the 0.7.0 DOM-only rule; the
  old A5 check only won by timing — now guarded by `p.screenshot` and re-checked
  late in A9). (2) B4's feed-chip assertion assumed a live agent; the chip text
  legitimately differs with/without watcher — assertion is now state-agnostic.

- **2026-07-05 — GRADUATION `sandbox/pin` -> `pin/` (top level): Suite A 5/5 +
  Suite B 5/5 from the new home.** Two findings fixed on the way: (1) unpacked
  extension ids derive from the DIRECTORY PATH — the move changed the id, the
  native-host manifests had to be regenerated (id is computable:
  sha256(path) -> a-p alphabet; install script default updated). Real Chrome
  needs a fresh "Load unpacked" from `nudge/extension` after the move. (2) a
  bridge losing the port race now EXITS instead of lingering as a zombie.

- **2026-07-05 — Suite B first full run: 5/5 PASS** (after global wiring + native
  host). Two test-artifact fixes on the way: generic-toast wait swallowed a
  rapid-fire pin (wait on store length instead), badge assertion ignored the
  pre-existing route backlog (pin_1 counts — correctly). Suite A re-run same day:
  all PASS. Watcher wakes observed in arrival order across 3 runs.
- **2026-07-05 — global wiring**: store → `~/.claude/nudge`, hooks/skill user-level,
  MCP entry removed; hook verified from foreign cwd. Native host standalone:
  started/running idempotent, bridge survives launcher death.
- **2026-07-04** — fire-and-forget pivot, agentLive chain, id-collision hardening
  (NEVER reset seq — a recycled id silently swallowed a real prompt), EADDRINUSE
  survivor fix, e2e collision rule (kill port 4700 holders before Suite A).
