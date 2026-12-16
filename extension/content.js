// Groundworks Nudge content script — UI prompting, fire-and-forget.
// Pin a PROMPT onto the running UI: element picker with layer chips (pick the
// ancestor you meant) or freehand lasso, composer, send — nothing stays on the
// page (no persistent markers). Feedback: Lucide-iconed feed chips top right
// (send/queued/done/connection events), pill badge = prompts in flight on this
// route, status dot/icon = live chain state (agent listening).
// Resolve-with-proof stays invisible: on resolve the bridge asks this script to
// re-capture the prompt's region as the after-screenshot (evidence loop).
// Context per prompt: selector (@medv/finder), source hint, outerHTML, computed
// styles, console + network errors, dual screenshots, author.
;(() => {
  if (window.top !== window) return // top frame only
  // Safari may reinject scripts when website access is granted. Keep one live
  // controller per extension world/document: duplicate window listeners make
  // the toolbar compete with itself for pointer and keyboard events.
  if (globalThis.__nudgeContentLoaded) return
  globalThis.__nudgeContentLoaded = true
  const NUDGE_PLATFORM = globalThis.__nudgePlatform || { bridgePort: null }
  const documentToken = crypto.randomUUID().replaceAll('-', '')
  async function boundedReply(operation, ms = 3000) {
    let timer
    try {
      return await Promise.race([
        operation,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Extension reply timed out')), ms) }),
      ])
    } finally { clearTimeout(timer) }
  }
  let browserSource = null
  let sourceRequest = null
  let sourceError = null // why the last registration failed; null while none has
  function ensureSource() {
    if (browserSource) return Promise.resolve(browserSource)
    // A transient startup/navigation race must not disable sending for the
    // entire document. Coalesce callers and retry at the next explicit send.
    if (!sourceRequest) sourceRequest = Promise.resolve()
      .then(() => boundedReply(chrome.runtime.sendMessage({ type: 'nudge-source-register', document: documentToken })))
      .then(result => {
        browserSource = result?.ok ? result.source : null
        sourceError = browserSource ? null : String(result?.error || 'worker returned no source')
        if (!browserSource) console.warn('[groundworks-nudge] tab registration failed:', sourceError)
        return browserSource
      })
      .catch(error => { sourceError = String(error); console.warn('[groundworks-nudge] tab registration failed:', sourceError); return null })
      .finally(() => { sourceRequest = null })
    return sourceRequest
  }
  const sourceReady = ensureSource()
  // Bridge endpoints. TEST SUITES may re-point them via
  // chrome.storage.local.nudgePort (set through the extension's service worker
  // BEFORE pages load) — real Chrome never sets it and stays on 4700. Root
  // cause: suites used to STEAL port 4700 from the live bridge, and the user's
  // real toolbar briefly showed the suite's test agent ("Agent: suite-e",
  // 2026-07-05). Tests never touch the live port again.
  let HTTP = 'http://localhost:4700'
  let WS = 'ws://localhost:4700'
  const ACCENT = '#b45a38'

  // ---------- shadow root + styles ----------
  const host = document.createElement('div')
  host.id = '__groundworks-nudge-host'
  host.dataset.nudgeExtension = chrome.runtime.id
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;'
  const root = host.attachShadow({ mode: 'open' })
  document.documentElement.appendChild(host)

  // Nudge chrome must be INERT for the page: clicks on the pill/queue/composer
  // bubble (composed) to document and count as outside-clicks — they dismissed
  // page popovers before one could pick them (bit us 2026-07-05, the
  // "Release final version?" dialog). Inner handlers run first (host is last in
  // the bubble path), then we stop everything here.
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'focusin']) {
    host.addEventListener(type, (e) => e.stopPropagation())
  }

  const sheet = new CSSStyleSheet()
  sheet.replaceSync(globalThis.__nudgeCss) // styles.js, loaded before this script
  root.adoptedStyleSheets = [sheet]

  const el = (tag, cls, html) => { const d = document.createElement(tag); d.className = cls; if (html) d.innerHTML = html; root.appendChild(d); return d }
  // official Lucide glyphs: mouse-pointer + circle-dashed
  const ICON_PICK = '<svg viewBox="0 0 24 24"><path d="M12.586 12.586 19 19"/><path d="M3.688 3.037a.497.497 0 0 0-.651.651l6.5 15.999a.501.501 0 0 0 .947-.062l1.569-6.083a2 2 0 0 1 1.448-1.479l6.124-1.579a.5.5 0 0 0 .063-.947z"/></svg>'
  const ICON_DRAW = '<svg viewBox="0 0 24 24"><path d="M10.1 2.182a10 10 0 0 1 3.8 0"/><path d="M13.9 21.818a10 10 0 0 1-3.8 0"/><path d="M17.609 3.721a10 10 0 0 1 2.69 2.7"/><path d="M2.182 13.9a10 10 0 0 1 0-3.8"/><path d="M20.279 17.609a10 10 0 0 1-2.7 2.69"/><path d="M21.818 10.1a10 10 0 0 1 0 3.8"/><path d="M3.721 6.391a10 10 0 0 1 2.7-2.69"/><path d="M6.391 20.279a10 10 0 0 1-2.69-2.7"/></svg>'
  // official Lucide grip-vertical as the drag handle — same stroke rendering
  // path as the neighbour icons (a hand-rolled 10x16 viewBox rendered blurry)
  const GRIP = '<svg viewBox="0 0 24 24"><circle cx="9" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="19" r="1"/></svg>'
  const pill = el('div', 'pill',
    `<span class="grip" title="Move">${GRIP}</span><span class="status"></span><span class="count"></span><span class="sep"></span><button class="btn-pick" title="Pick element (P)">${ICON_PICK}<span>Pick</span></button><button class="btn-draw" title="Freeform region (F)">${ICON_DRAW}<span>Freeform</span></button><span class="sep who-sep"></span><span class="who" title=""><span class="who-kind"></span><span class="who-label"></span><span class="who-id"></span><span class="who-wake"></span><span class="who-host"></span></span>`)
  const hl = el('div', 'hl', '<span class="chip"></span>')
  const draw = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  draw.setAttribute('class', 'draw')
  root.appendChild(draw)
  const composer = el('div', 'composer',
    '<div class="tip"></div><div class="inner"><div class="layers"></div><div class="meta" title="Drag to move"></div><textarea placeholder="Nudge… (↩ send · ⇧↩ newline · Esc cancel · ⇧click add element · empty ↩ = numbered mark)"></textarea><div class="row"><button class="cancel">Cancel</button><button class="send">Send</button></div></div>')
  const feed = el('div', 'feed')
  // queue popover: click the pill badge -> read-only list of this route's open
  // prompts (what the count MEANS). No management UI on the page — resolving
  // stays the agent's job; this is a peek, in the composer's midnight language.
  const queue = el('div', 'queue', '<div class="q-head"></div><div class="q-list"></div>')
  const whoMenu = el('div', 'who-menu', '<div class="q-head">Switch session</div><div class="w-list"></div>')
  // status hint: a click on the (otherwise mute) status dot explains the CURRENT
  // state and what to do — no agent, bridge unavailable, or pull delivery
  const statusMenu = el('div', 'status-menu', '<div class="q-head"></div><div class="sm-body"></div>')
  const dots = el('div', 'dots') // open-prompt dots: amber status per marked element

  // "Groundworks Nudge Sans" (IBM Plex Sans, OFL — see fonts/README.md for why it
  // carries our name and not IBM's). Self-contained: @font-face cannot load from
  // a shadow-root adopted sheet, so declare it once at DOCUMENT level; the woff2
  // ships WITH the extension (web_accessible_resources) — no dependency on the
  // host page. TWO files, because this family has a REAL drawn italic (the "a"
  // turns single-storey) — not a synthesised slant like the faces before it.
  if (!document.getElementById('__groundworks-nudge-font')) {
    const f = document.createElement('style')
    f.id = '__groundworks-nudge-font'
    const face = (file, style) => `@font-face { font-family: "Groundworks Nudge Sans"; src: url("${chrome.runtime.getURL(file)}") format("woff2-variations"); font-weight: 100 700; font-style: ${style}; font-display: swap; }`
    // Plex Mono for the machine strings — selectors, ids, hosts. Shipped rather
    // than left to ui-monospace, which is three different faces on macOS, Windows
    // and Linux; an open-source install should look the same everywhere.
    const mono = `@font-face { font-family: "Groundworks Nudge Mono"; src: url("${chrome.runtime.getURL('fonts/rn-mono.woff2')}") format("woff2"); font-weight: 400; font-display: swap; }`
    f.textContent = face('fonts/rn-sans.woff2', 'normal') + face('fonts/rn-sans-italic.woff2', 'italic') + mono
    document.head.appendChild(f)
  }
  const composerGrip = composer.querySelector('.meta')
  const ta = composer.querySelector('textarea')
  const inputKeyHandlers = new WeakMap()
  root.addEventListener('groundworks-nudge-input-key', (event) => {
    let key
    try { key = JSON.parse(event.detail) } catch { return }
    if (!key || typeof key.key !== 'string' || key.key.length > 64) return
    const path = event.composedPath()
    // MAIN-world capture fences the real key before it traverses the page.
    // Handle only Nudge's UI commands here; cancelling this shadow-local event
    // cancels the original default. All ordinary editing stays native.
    const command = { key: key.key, shiftKey: key.shiftKey === true,
      ctrlKey: key.ctrlKey === true, metaKey: key.metaKey === true,
      altKey: key.altKey === true, isComposing: key.isComposing === true,
      composedPath: () => path, preventDefault: () => event.preventDefault(),
      stopPropagation: () => event.stopPropagation() }
    const field = path.find(node => inputKeyHandlers.has(node))
    if (field) inputKeyHandlers.get(field)(command)
    else onWinKeyDown(command)
  })
  const btnPick = pill.querySelector('.btn-pick')
  const btnDraw = pill.querySelector('.btn-draw')
  pill.querySelector('.count').addEventListener('click', (e) => {
    e.stopPropagation()
    queue.classList.contains('on') ? hideQueue() : showQueue()
  })
  const layersRow = composer.querySelector('.layers')

  let author = ''
  chrome.storage.sync.get('nudgeAuthor', (v) => { author = v.nudgeAuthor || '' })

  // ---------- "off" is a decision, not a tab detail ----------
  // The toggle (icon / Alt+C) lived ONLY in the sessionStorage snapshot, i.e. per
  // tab: switch off, open a new tab — and the toolbar was back (2026-08-05:
  // "when I click it to make it inactive, I'd like the toolbar to hide as
  // well. Right now it is always visible").
  // Off now stays off: chrome.storage.local is the truth — cross-origin, it
  // survives tab, reload and browser restart, and onChanged flips every open tab
  // at once. localStorage only mirrors it because it is SYNCHRONOUSLY readable:
  // a fresh tab then never shows the bar in the first place, instead of taking
  // it away a frame later.
  const OFF_KEY = '__rootsNudgeOff'
  const offSync = () => { try { return localStorage.getItem(OFF_KEY) === '1' } catch { return false } }
  function mirrorOff(off) { try { off ? localStorage.setItem(OFF_KEY, '1') : localStorage.removeItem(OFF_KEY) } catch { /* storage blocked */ } }
  function persistOff(off) {
    mirrorOff(off)
    try { chrome.storage.local.set({ nudgeOff: off }) } catch { /* extension reloading */ }
  }

  // ---------- state: off | idle | picking | drawing | composing ----------
  let mode = 'off'
  let picked = null // { el, rect, selector, source, stroke?, chain? }
  let strokePts = []
  let strokePath = null

  function clearStroke() { draw.innerHTML = ''; strokePts = []; strokePath = null }
  // ---------- quiet pages: the page carries the conversation, Nudge stays out of sight ----------
  // A page that renders its own choice and feedback (a sandbox variant bar) declares
  // <html data-nudge-chrome="quiet">. Nudge stays ON there — the declared send and
  // the bridge work — but its toolbar, its markers and its toasts stay hidden until
  // the user shows the toolbar: the toolbar icon or its shortcut toggles only that
  // on such a page, and P/F bring it up with their tool (2026-11-18).
  const QUIET_KEY = 'groundworks-nudge-shown'
  const quietPage = () => document.documentElement.getAttribute('data-nudge-chrome') === 'quiet'
  let shownOnQuiet = false
  try { shownOnQuiet = sessionStorage.getItem(QUIET_KEY) === '1' } catch { /* storage blocked */ }
  const tucked = () => mode !== 'off' && quietPage() && !shownOnQuiet && (mode === 'idle' || mode === 'off')
  function showOnQuiet(on) {
    shownOnQuiet = on
    try { on ? sessionStorage.setItem(QUIET_KEY, '1') : sessionStorage.removeItem(QUIET_KEY) } catch { /* storage blocked */ }
  }
  function applyChrome() {
    const hidden = mode === 'off' || tucked()
    pill.style.display = hidden ? 'none' : 'flex'
    dots.style.display = hidden ? 'none' : 'block'
  }
  // "Off" puts Nudge's own chrome away. A quiet page has none on show: its own
  // controls carry the conversation, so there "off" hides the toolbar and leaves
  // the declared send connected. Otherwise one click on the icon in any other tab
  // cut every page's own send, with nothing on that page to switch it back on.
  const switchedOff = () => offSync() && !quietPage()
  function followOff() {
    if (switchedOff()) { if (mode !== 'off') setMode('off') }
    else if (mode === 'off') setMode('idle')
  }
  const chromeWatch = new MutationObserver(() => { if (!dead) { followOff(); applyChrome() } })
  chromeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-nudge-chrome'] })
  function setMode(next) {
    mode = next
    applyChrome()
    btnPick.classList.toggle('active', next === 'picking')
    btnDraw.classList.toggle('active', next === 'drawing')
    draw.classList.toggle('on', next === 'drawing')
    if (next !== 'picking' && next !== 'composing') hl.classList.remove('on')
    if (next !== 'composing') { endComposerDrag(); composer.style.display = 'none'; picked = null; clearStroke(); clearMulti() }
    document.documentElement.style.cursor = next === 'picking' ? 'crosshair' : ''
    // a page's own send control (see "declared send") works while Nudge is on
    document.documentElement.toggleAttribute('data-nudge-send-ready', next !== 'off')
    updatePill() // toolbar icon reflects on/off
    saveSnap() // leaving the composer also CLEARS the restore point (see below)
  }
  btnPick.addEventListener('click', () => setMode(mode === 'picking' ? 'idle' : 'picking'))
  btnDraw.addEventListener('click', () => setMode(mode === 'drawing' ? 'idle' : 'drawing'))

  // ---------- movable toolbar: drag via the grip handle, position persists ----------
  const grip = pill.querySelector('.grip')
  const EDGE = 4 // breathing room between the toolbar and the viewport edge
  const CORNER = 20 // the default spot, mirrors `.pill { top: 20px; right: 20px }` in styles.js
  // The viewport as the toolbar may use it: `clientWidth` excludes the classic
  // scrollbar, `innerWidth` does not — the bar must not hide under it either.
  // Quirks-mode documents report something else entirely on the documentElement,
  // so only a plausible scrollbar (≤ 40px) is believed.
  const inView = (client, inner) => (client > 0 && inner - client <= 40 ? client : inner)
  const viewW = () => inView(document.documentElement.clientWidth, window.innerWidth)
  const viewH = () => inView(document.documentElement.clientHeight, window.innerHeight)
  // Two different things, deliberately kept apart: where the user PUT the toolbar
  // (the intent, unclamped) and where it is DRAWN (that intent pushed inside the
  // current viewport). So a viewport that shrinks under the bar only BORROWS the
  // position — the bar returns to its spot the moment the room is back.
  let pillWant = null // null = the default corner, top right
  let pillBox = { w: 200, h: 36 } // last measured size — the pill is display:none while the overlay is off

  function placePill(x, y) { pillWant = { x, y }; fitPill() }

  // The toolbar has to be COMPLETELY visible at all times — 2026-07-31:
  // "when a browser opens automatically or I open the inspection bar on the
  // right, the toolbar is often covered and gone". Two things
  // move under it and only one of them was ever watched: the VIEWPORT shrinks
  // (DevTools docked right, a small automation window, browser zoom) — and the
  // PILL GROWS, when the session label, the id, the localhost pill, the "Pull"
  // tag or the badge land on a WS frame long after it was placed. A bar that
  // fitted a second ago then hangs over the edge with nothing to correct it.
  // So: measure now, clamp now, on every signal that either of the two changed.
  function fitPill() {
    if (pill.offsetWidth && pill.offsetHeight) pillBox = { w: pill.offsetWidth, h: pill.offsetHeight }
    const { w, h } = pillBox // measurable only while visible — otherwise the last known box
    const vw = viewW(), vh = viewH()
    const want = pillWant || { x: vw - w - CORNER, y: CORNER } // never dragged: the default corner
    // Math.max on the upper bound: a viewport too narrow for the whole bar keeps
    // its LEFT edge (grip, status, Pick) reachable instead of cutting off both.
    const x = Math.min(Math.max(EDGE, want.x), Math.max(EDGE, vw - w - EDGE))
    const y = Math.min(Math.max(EDGE, want.y), Math.max(EDGE, vh - h - EDGE))
    Object.assign(pill.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' })
    // everything that hangs off the toolbar follows it while it moves
    placeFeed()
    if (queue.classList.contains('on')) trackPopover(queue)
    if (whoMenu.classList.contains('on')) trackPopover(whoMenu)
    if (statusMenu.classList.contains('on')) trackPopover(statusMenu)
  }
  // the feedback chips live directly under the toolbar and track it (the pill
  // moves) — left-aligned to the pill, capped to its width so they sit tidily
  // under it instead of floating in the screen corner
  function placeFeed() {
    const r = pill.getBoundingClientRect()
    Object.assign(feed.style, { top: (r.bottom + 8) + 'px', left: r.left + 'px', right: 'auto', maxWidth: Math.max(220, r.width) + 'px' })
    // a chip row is wider than a narrow bar — pull it back in, or the same
    // right-hand DevTools panel that used to cut off the toolbar cuts off the
    // feedback instead. Only with chips up: the measurement forces a layout and
    // this runs on every frame of a drag.
    if (!feed.children.length) return
    const f = feed.getBoundingClientRect()
    if (f.width && f.right > viewW() - EDGE) feed.style.left = Math.max(EDGE, viewW() - f.width - EDGE) + 'px'
    if (f.bottom > viewH() - EDGE) feed.style.top = Math.max(EDGE, r.top - f.height - 8) + 'px'
  }
  // Menus follow the toolbar, flip above at the bottom edge, and scroll their
  // contents when neither side has enough room. Keep the caret on its control.
  function anchorPopover(popover, anchorEl, W) {
    popover._anchor = anchorEl
    popover._w = W
    trackPopover(popover)
  }
  function trackPopover(popover) {
    if (!popover._anchor) return
    const pillR = pill.getBoundingClientRect()
    const a = popover._anchor.getBoundingClientRect()
    const width = Math.min(popover._w, Math.max(0, viewW() - 16))
    popover.style.width = width + 'px'
    const caretX = a.left + a.width / 2
    const left = Math.max(8, Math.min(caretX - 32, viewW() - width - 8))
    const body = popover.lastElementChild
    const naturalHeight = popover.firstElementChild.offsetHeight + body.scrollHeight + 2
    const below = Math.max(0, viewH() - pillR.bottom - 18)
    const above = Math.max(0, pillR.top - 18)
    const flipped = naturalHeight > below && above > below
    const room = flipped ? above : below
    popover.style.maxHeight = room + 'px'
    const height = popover.offsetHeight
    const top = flipped ? pillR.top - 10 - height : pillR.bottom + 10
    Object.assign(popover.style, { top: Math.max(8, Math.min(top, viewH() - height - 8)) + 'px', left: left + 'px', right: 'auto' })
    popover.classList.toggle('above', flipped)
    popover.style.setProperty('--caret-x', Math.max(16, Math.min(caretX - left, width - 16)) + 'px')
  }
  // Content can grow after opening (agent roster, queue, amendment textarea,
  // asynchronous offline status). Observe child changes without a layout loop.
  const popoverObserver = new MutationObserver(() => {
    for (const popover of [queue, whoMenu, statusMenu]) if (popover.classList.contains('on')) trackPopover(popover)
  })
  const popoverResizeObservers = []
  for (const popover of [queue, whoMenu, statusMenu]) {
    popoverObserver.observe(popover, { childList: true, subtree: true, characterData: true })
    try {
      const observer = new ResizeObserver(() => { if (popover.classList.contains('on')) trackPopover(popover) })
      observer.observe(popover.lastElementChild); popoverResizeObservers.push(observer)
    } catch { /* viewport resize remains available */ }
  }
  chrome.storage.local.get('nudgePillPos', ({ nudgePillPos }) => {
    if (nudgePillPos) requestAnimationFrame(() => placePill(nudgePillPos.x, nudgePillPos.y))
  })
  let dragOff = null
  let dragPointerId = null
  // Safari can decline pointer capture for a shadow-DOM handle. Keep the drag
  // listener on the window while a pointer is active; capture below is merely
  // an optimisation, not the delivery mechanism.
  const movePill = (e) => {
    if (!dragOff || e.pointerId !== dragPointerId) return
    e.preventDefault()
    placePill(e.clientX - dragOff.x, e.clientY - dragOff.y)
  }
  const endPillDrag = (e) => {
    if (!dragOff || (e && e.pointerId !== dragPointerId)) return
    const pointerId = dragPointerId
    dragOff = null
    dragPointerId = null
    try { if (grip.hasPointerCapture?.(pointerId)) grip.releasePointerCapture(pointerId) } catch { /* capture was unavailable */ }
    grip.classList.remove('dragging')
    window.removeEventListener('pointermove', movePill, true)
    window.removeEventListener('pointerup', endPillDrag, true)
    window.removeEventListener('pointercancel', endPillDrag, true)
    window.removeEventListener('blur', cancelPillDrag, true)
    // the drop point as SEEN, not the raw pointer (which may have left the window
    // mid-drag) — that is what "back to where I put it" has to mean
    const r = pill.getBoundingClientRect()
    pillWant = { x: r.left, y: r.top }
    try { chrome.storage.local.set({ nudgePillPos: pillWant }).catch(() => {}) } catch { /* context ended */ }
    saveSnap() // same position on the next load, WITHOUT waiting for storage
  }
  const cancelPillDrag = () => endPillDrag()
  grip.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0) return
    e.preventDefault()
    const r = pill.getBoundingClientRect()
    dragOff = { x: e.clientX - r.left, y: e.clientY - r.top }
    dragPointerId = e.pointerId
    grip.classList.add('dragging')
    window.addEventListener('pointermove', movePill, true)
    window.addEventListener('pointerup', endPillDrag, true)
    window.addEventListener('pointercancel', endPillDrag, true)
    window.addEventListener('blur', cancelPillDrag, true)
    try { grip.setPointerCapture(e.pointerId) } catch { /* synthetic events */ }
  })
  // every signal that the viewport changed shape: a docked DevTools panel and a
  // resized window both land here, browser zoom does too
  addEventListener('resize', fitPill, { passive: true })
  window.visualViewport?.addEventListener('resize', fitPill, { passive: true })
  // …and the bar's OWN box: the session label, the badge and the font arrive
  // asynchronously, and no resize event fires for that
  try { new ResizeObserver(() => fitPill()).observe(pill) } catch { /* no ResizeObserver — resize handling still applies */ }

  // ---------- shared: selector, source hint, styles ----------
  const inOverlay = (e) => e.composedPath().includes(host)
  function sourceHint(target) {
    const carrier = target.closest('[data-astro-source-file],[data-insp-path]')
    if (!carrier) return null
    if (carrier.dataset.astroSourceFile)
      return carrier.dataset.astroSourceFile + (carrier.dataset.astroSourceLoc ? ':' + carrier.dataset.astroSourceLoc : '')
    return carrier.dataset.inspPath || null
  }
  // cheap structural path — no uniqueness search. Used for the HOVER chip (runs
  // per mousemove) and as the fallback when the finder fails.
  function fastPath(node) {
    if (node.id) return '#' + CSS.escape(node.id)
    const parts = []
    let cur = node
    while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 8) {
      if (cur.id) { parts.unshift('#' + CSS.escape(cur.id)); break }
      let part = cur.tagName.toLowerCase()
      const cls = [...cur.classList].slice(0, 2)
      if (cls.length) part += '.' + cls.map(CSS.escape).join('.')
      const same = cur.parentElement ? [...cur.parentElement.children].filter(s => s.tagName === cur.tagName) : []
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`
      parts.unshift(part)
      cur = cur.parentElement
    }
    return parts.join(' > ')
  }
  // shortest UNIQUE selector via vendored @medv/finder (up to 300ms search) —
  // only at commit points (click/retarget/lasso), never in the mousemove path
  // Prefer a REAL id (DevTools convention): unique in the document and not
  // machine-looking. finder's wordLike heuristic rejects legit ids with short
  // segments (#g-modal-title, #dz-card — any segment ≤2 chars) and degrades to
  // brittle class paths that break on the next re-render (Suite F fixture
  // finding, 2026-07-05). Machine-looking = framework-generated (:r5:, hex
  // hashes, long digit runs) — those stay with finder's heuristics.
  const MACHINE_ID = /[:]|\d{3,}|[0-9a-f]{8,}/i
  function cssPath(node) {
    const id = node.id
    if (id && !MACHINE_ID.test(id)) {
      try { if (document.querySelectorAll(`#${CSS.escape(id)}`).length === 1) return `#${CSS.escape(id)}` } catch { /* invalid selector */ }
    }
    try { return window.__nudgeFinder(node, { timeoutMs: 300 }) } catch { return fastPath(node) }
  }
  // computed styles, categorized (stagewise pattern) — the agent reads
  // "typography vs box vs surface" faster than a flat list
  const STYLE_KEYS = {
    typography: ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'color', 'textAlign'],
    box: ['display', 'padding', 'margin', 'width', 'height', 'gap', 'borderRadius'],
    surface: ['backgroundColor', 'border', 'boxShadow', 'opacity'],
  }
  function pickStyles(node) {
    const cs = getComputedStyle(node)
    const out = {}
    for (const [group, keys] of Object.entries(STYLE_KEYS)) {
      const g = {}
      for (const k of keys) {
        const v = cs[k]
        if (v && v !== 'normal' && v !== 'auto' && v !== 'none' && v !== '0px none rgb(0, 0, 0)' && v !== '1') g[k] = v
      }
      if (Object.keys(g).length) out[group] = g
    }
    return out
  }
  // robust second locator (stagewise pattern): CSS selectors break when classes
  // change; a structural xpath survives styling refactors
  function xpathOf(node) {
    const parts = []
    let cur = node
    while (cur && cur.nodeType === 1 && cur !== document.documentElement && parts.length < 12) {
      let i = 1
      for (let s = cur.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === cur.tagName) i++
      parts.unshift(`${cur.tagName.toLowerCase()}[${i}]`)
      cur = cur.parentElement
    }
    return '/html/' + parts.join('/')
  }
  const textOf = (node) => (node?.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 300)
  const elAt = (x, y) => document.elementsFromPoint(x, y).find(n => n !== host && !host.contains(n) && n.nodeType === 1)
  const shortLabel = (n) => n.tagName.toLowerCase() + (n.id ? '#' + n.id : (n.classList[0] ? '.' + n.classList[0] : ''))

  // ---------- parts: what a page draws without elements ----------
  // A canvas grid or chart has no node per cell, so a pick would only ever hit
  // the whole canvas. A generic DOM contract, not an adapter: the page marks the
  // element that draws them with `data-nudge-parts` and answers, synchronously,
  // `groundworks-nudge:part-request` (detail: JSON `{x, y}` in viewport pixels,
  // or `{id}` for where a known part is now) by dispatching
  // `groundworks-nudge:part` on the same element (detail: JSON
  // `{id, label, text?, rect: {left, top, width, height}}`, or nothing). The id
  // is the page's own stable address (a cell `B15`); Nudge gives it no meaning.
  const PART_HOST = '[data-nudge-parts]'
  const partHost = (n) => n?.closest?.(PART_HOST) || null
  function cleanPart(a) {
    if (!a || typeof a !== 'object') return null
    const id = String(a.id ?? '').trim().slice(0, 200)
    const r = a.rect
    if (!id || !r || ![r.left, r.top, r.width, r.height].every(Number.isFinite) || r.width <= 0 || r.height <= 0) return null
    const one = (v, max) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max)
    return { id, label: one(a.label, 200) || id, text: one(a.text, 300),
      rect: { left: r.left, top: r.top, width: r.width, height: r.height, right: r.left + r.width, bottom: r.top + r.height } }
  }
  function askPart(hostEl, query) {
    let answer = null
    const take = (e) => { try { answer = typeof e.detail === 'string' ? JSON.parse(e.detail) : null } catch { answer = null } }
    hostEl.addEventListener('groundworks-nudge:part', take)
    try { hostEl.dispatchEvent(new CustomEvent('groundworks-nudge:part-request', { bubbles: true, detail: JSON.stringify(query) })) } catch { /* page listener threw */ }
    hostEl.removeEventListener('groundworks-nudge:part', take)
    return cleanPart(answer)
  }
  // the part under a point, when the node there draws parts; null otherwise
  function partAt(node, x, y) {
    const h = partHost(node)
    const part = h ? askPart(h, { x, y }) : null
    return part ? { host: h, part } : null
  }
  const partInfo = (part) => part ? { id: part.id, label: part.label, text: part.text } : null
  // the live rectangle of a mark: its element, or the part's current place (a
  // grid scrolls inside its canvas); the pick-time rect when nothing answers
  function markRect(t) {
    if (!t.el) return t.rect
    if (!t.part) return t.el.getBoundingClientRect()
    return askPart(t.el, { id: t.part.id })?.rect || t.rect
  }
  // a part's context is its host's, named by the part: what the agent reads first
  const withPart = (ctx, part) => part ? { ...ctx, part: partInfo(part), innerText: part.text || part.label } : ctx

  // ---------- element picking ----------
  function onMove(e) {
    if (mode !== 'picking' || inOverlay(e)) { if (mode === 'picking') hl.classList.remove('on'); return }
    const t = e.target
    if (!(t instanceof Element)) return
    const hit = partAt(t, e.clientX, e.clientY)
    if (hit) { highlight(hit.part.rect, hit.part.label); return }
    // hover chip = cheap label only; the unique finder selector is computed on click
    highlight(t.getBoundingClientRect(), sourceHint(t) || fastPath(t))
  }
  function highlight(r, label, anchored = false) {
    // one persistent node, only inline geometry changes -> the CSS transition
    // makes the box GLIDE between elements instead of jumping (frontman pattern)
    hl.classList.add('on')
    hl.classList.toggle('anchored', anchored)
    hl.classList.toggle('flip', r.top < 30) // no room above -> chip flips below
    Object.assign(hl.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' })
    hl.querySelector('.chip').textContent = label ?? ''
  }
  // ---------- multi-selection (Shift+click, stagewise pattern) ----------
  // Shift collects elements into ONE mark/prompt ("swap these two");
  // a plain click resets to single mode. Outlines are transient — they exist
  // only while composing (fire-and-forget: nothing survives the send/Esc).
  // `el`/`outline` are null for an entry restored after a page reload until its
  // element is found again (see relocate) — `frozen` always holds the context.
  let multi = [] // [{ el, part?, rect?, selector, source, frozen, outline }]
  function multiOutlineFor(el) {
    const o = document.createElement('div')
    o.className = 'hl-multi'
    root.appendChild(o)
    return o
  }
  function repositionMulti() {
    for (const m of multi) {
      if (!m.el || !m.outline) continue // restored but not relocated yet
      const r = markRect(m)
      Object.assign(m.outline.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' })
    }
  }
  function clearMulti() {
    for (const m of multi) m.outline?.remove()
    multi = []
    removeEventListener('scroll', repositionMulti, true)
    removeEventListener('resize', repositionMulti)
  }
  function trackMulti() { addEventListener('scroll', repositionMulti, true); addEventListener('resize', repositionMulti) }
  function addToMulti(el, part = null) {
    const i = multi.findIndex(m => m.el === el && (m.part?.id || null) === (part?.id || null))
    if (i >= 0) { multi[i].outline?.remove(); multi.splice(i, 1) } // shift on selected = toggle off
    else {
      if (multi.length === 0) trackMulti()
      const selector = cssPath(el), source = sourceHint(el)
      multi.push({ el, part: partInfo(part), rect: part?.rect || el.getBoundingClientRect(), selector, source,
        frozen: withPart(elementContext(el, selector, source), part), outline: multiOutlineFor(el) })
    }
    repositionMulti()
  }
  function multiMeta() {
    composer.querySelector('.meta').textContent =
      `${multi.length} element${multi.length === 1 ? '' : 's'} · ` + multi.map(m => m.part?.label || m.selector).join(' · ').slice(0, 90)
    layersRow.style.display = 'none' // layer chips are a single-pick affordance
  }

  // PICK fires on POINTERDOWN, not click (DevTools-inspector pattern): on live
  // pages a mousedown can trigger re-renders (RTC comment rail, editor focus
  // dances) that destroy the target before mouseup — the click event then never
  // arrives (bit us 2026-07-05 on the v2 editor's comment rail, whose
  // ProseMirror layer additionally overlays the rail area). preventDefault on
  // pointerdown also suppresses the whole downstream mouse cascade — pick mode
  // takes the interaction over completely.
  // The pick acts on POINTERDOWN — but canceling pointerdown does NOT cancel
  // the trailing CLICK (only the compatibility mouse events). An anchor under
  // the pick would still navigate (hash links re-route SPAs, real links unload
  // the page mid-composer — Suite F fixture finding, 2026-07-05). Swallow EXACTLY
  // the one trailing click of the pick gesture — not a time window, which would
  // also kill the user's next deliberate click (that broke the file dialog in
  // Suite E). A short deadline clears the flag if the click never arrives (the
  // picked node got detached before click, so the sequence never completes).
  let eatNextClick = 0 // timestamp deadline; 0 = nothing pending
  function onClickSuppress(e) {
    if (inOverlay(e)) return
    if (mode === 'picking') { e.preventDefault(); e.stopPropagation(); return }
    if (eatNextClick && Date.now() < eatNextClick) { eatNextClick = 0; e.preventDefault(); e.stopPropagation() }
  }
  function onClick(e) {
    // Shift extends a selection that started as a PLAIN pick, too. The composer
    // is open and mode is 'composing' by then, which used to bail out one line
    // below — so "⇧click add element" (the composer's own placeholder) only ever
    // held when Shift was already down on the very FIRST click (bit us
    // 2026-07-29: "doesn't work reliably" — it worked or not depending on how
    // the selection happened to start). Element picks only: a lasso region has
    // no element to collect with.
    const extending = mode === 'composing' && e.shiftKey && !!picked && !picked.stroke
    if ((mode !== 'picking' && !extending) || inOverlay(e) || !e.isPrimary) return
    e.preventDefault(); e.stopPropagation()
    eatNextClick = Date.now() + 700 // consume the trailing click, or lapse
    const t = e.target
    if (!(t instanceof Element)) return
    // The PICK is the mark — no send needed, and for ELEMENTS no screenshot:
    // selector + xpath + innerText + outerHTML + styles fully identify a DOM
    // node. Screenshots are exclusive to the Freeform (lasso) tool.
    if (e.shiftKey) {
      // Shift starts/extends a multi-selection (Finder/Figma convention:
      // plain click = ONE fresh element, only Shift collects — 0.10.0 aligned
      // code with the documented behaviour)
      // Seed the set with what is ALREADY marked, so the first Shift+click ADDS
      // to the single pick instead of starting over from nothing.
      if (!multi.length && picked?.el && !picked.stroke) addToMulti(picked.el, picked.part && { ...picked.part, rect: picked.rect })
      const hit = partAt(t, e.clientX, e.clientY)
      if (hit) addToMulti(hit.host, hit.part); else addToMulti(t)
      if (!multi.length) { setMode('idle'); return } // toggled the last one away
      // lead = the first entry with a LIVE element; after a reload-restore the
      // head of the set can be an element the app never rendered again — keep the
      // restored mark as the anchor then instead of dereferencing a null.
      const lead = multi.find(m => m.el)
      if (lead) picked = { el: lead.el, part: lead.part, rect: markRect(lead), selector: lead.selector, source: lead.source, frozen: lead.frozen, generation: crypto.randomUUID().replaceAll('-', '') }
      postSelection(null, { keepShot: false })
      if (composer.style.display !== 'block') openComposer(picked.rect)
      multiMeta()
      mode = 'picking' // keep collecting despite the open composer
      // A real Shift-click may move focus to the page. Return typing to the
      // retained draft so p/f in the next word cannot become tool shortcuts.
      ta.focus({ preventScroll: true })
      saveSnap()
      return
    }
    clearMulti() // plain click resets any active multi-selection to a single pick
    // a part drawn on a canvas: the mark is the part, its host the element
    const hit = partAt(t, e.clientX, e.clientY)
    const node = hit ? hit.host : t
    // single pick: ancestor chain for the layer chips
    const chain = [node]
    let cur = node.parentElement
    while (cur && cur !== document.body && chain.length < 5) { chain.push(cur); cur = cur.parentElement }
    retarget(node, chain, hit?.part || null)
    postSelection(null, { keepShot: false }) // drops any stale screenshot for this mark
    openComposer(picked.rect)
  }
  function retarget(node, chain, part = null) {
    const fromChip = !!picked && !chain
    const selector = cssPath(node), source = sourceHint(node)
    picked = {
      generation: fromChip ? picked.generation : crypto.randomUUID().replaceAll('-', ''),
      el: node, chain: chain || picked?.chain,
      // the part picked first stays on offer as a chip after a switch to an ancestor
      chainPart: chain ? partInfo(part) : picked?.chainPart || null,
      part: partInfo(part),
      rect: part?.rect || node.getBoundingClientRect(), selector, source,
      // context FROZEN at pick time: the mark survives a page reload even when
      // the element behind it does not (see the reload-resilience section)
      frozen: withPart(elementContext(node, selector, source), part),
    }
    highlight(picked.rect)
    renderMeta()
    renderLayerChips()
    // chip switch = the mark changed; update the selection (no new screenshot —
    // the pick-time crop with padding covers the ancestor region well enough)
    if (fromChip) postSelection(null)
    saveSnap()
  }
  // publish "what is marked right now" to the bridge (latest-wins, fire-and-forget).
  // keepShot: false marks prior screenshots stale (fresh pick, new shot incoming);
  // true (default) lets the bridge keep them (chip retarget, same region).
  // full DOM context for one element (shared by selection, nudges, multi targets)
  function elementContext(el, selector, source) {
    return {
      selector, source: source ?? sourceHint(el),
      xpath: xpathOf(el),
      innerText: textOf(el),
      outerHTML: el.outerHTML.slice(0, 1200),
      styles: pickStyles(el),
    }
  }
  // context of a mark: LIVE when the element is on the page, otherwise the copy
  // frozen at pick time (a reload can take the element with it — the nudge keeps
  // everything the agent needs either way)
  const contextOf = (t) => (t.el ? withPart(elementContext(t.el, t.selector, t.source), t.part) : (t.frozen || { selector: t.selector, source: t.source }))
  const multiTargets = () => multi.length > 1 ? multi.map(contextOf) : undefined

  let selectionTail = Promise.resolve()
  function postSelection(shot, { keepShot = true } = {}) {
    const t = picked
    if (!t) return
    const r = t.rect
    const payload = {
        url: location.href, title: document.title,
        ...contextOf(t),
        targets: multiTargets(),
        rect: { x: r.left, y: r.top, w: r.width || (r.right - r.left), h: r.height || (r.bottom - r.top) },
        viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
        screenshot: shot?.dataUrl || undefined,
        screenshotFull: shot?.fullDataUrl || undefined,
        selectionGeneration: t.generation,
        keepShot,
    }
    // Keep the initial generation announcement ahead of its asynchronous image.
    // Snapshot the selected target now; a later capture never borrows a new mark.
    selectionTail = selectionTail.catch(() => {}).then(async () => {
      await sourceReady
      if (picked !== t || !browserSource) return
      await fetch(HTTP + '/selection', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, browserSource }), signal: AbortSignal.timeout(3000),
      })
    }).catch(() => { /* bridge down — icon shows it */ })
  }
  function renderLayerChips() {
    if (!picked?.chain || picked.chain.length + (picked.chainPart ? 1 : 0) < 2) { layersRow.style.display = 'none'; return }
    layersRow.style.display = 'flex'
    layersRow.innerHTML = ''
    const host = picked.chain[0], part = picked.chainPart
    if (part) {
      const b = document.createElement('button')
      b.textContent = part.id
      b.classList.toggle('active', picked.el === host && picked.part?.id === part.id)
      b.addEventListener('click', () => { const live = askPart(host, { id: part.id }); if (live) retarget(host, null, live) })
      layersRow.appendChild(b)
    }
    for (const node of picked.chain) {
      const b = document.createElement('button')
      b.textContent = shortLabel(node)
      b.classList.toggle('active', node === picked.el && !picked.part)
      b.addEventListener('click', () => retarget(node))
      layersRow.appendChild(b)
    }
  }

  // ---------- freehand lasso (Cursor-Design-Mode-style circling) ----------
  let drawPointerId = null
  draw.addEventListener('pointerdown', (e) => {
    if (mode !== 'drawing' || !e.isPrimary) return
    e.preventDefault()
    drawPointerId = e.pointerId
    strokePts = [[e.clientX, e.clientY]]
    strokePath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    draw.innerHTML = ''
    draw.appendChild(strokePath)
    // capture is best-effort: the svg covers the viewport anyway, and synthetic
    // pointer events (tests) can make setPointerCapture throw
    try { draw.setPointerCapture(e.pointerId) } catch { /* keep drawing */ }
  })
  draw.addEventListener('pointermove', (e) => {
    // accept only the pointer that started the stroke, with the button still held -
    // stray hover events from other sources must not pollute the polyline
    if (mode !== 'drawing' || !strokePath || e.pointerId !== drawPointerId || !(e.buttons & 1)) return
    const [lx, ly] = strokePts[strokePts.length - 1]
    if (Math.hypot(e.clientX - lx, e.clientY - ly) < 4) return // thin the polyline
    strokePts.push([e.clientX, e.clientY])
    strokePath.setAttribute('d', 'M' + strokePts.map(p => p.join(' ')).join(' L '))
  })
  draw.addEventListener('pointerup', (e) => {
    if (e.pointerId !== drawPointerId) return
    drawPointerId = null
    if (mode !== 'drawing' || strokePts.length < 3) { clearStroke(); return }
    strokePath.setAttribute('d', strokePath.getAttribute('d') + ' Z') // close the lasso
    const xs = strokePts.map(p => p[0]), ys = strokePts.map(p => p[1])
    const bbox = { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
    bbox.width = bbox.right - bbox.left; bbox.height = bbox.bottom - bbox.top
    // context: topmost real element at the lasso centroid
    const cx = bbox.left + bbox.width / 2, cy = bbox.top + bbox.height / 2
    const centerEl = elAt(cx, cy) || document.body
    const selector = cssPath(centerEl), source = sourceHint(centerEl)
    picked = {
      generation: crypto.randomUUID().replaceAll('-', ''),
      el: centerEl, rect: bbox, selector, source,
      frozen: elementContext(centerEl, selector, source),
      stroke: strokePts.map(([x, y]) => [Math.round(x), Math.round(y)]),
      regionAnchor: regionPosition(centerEl),
    }
    // the circled region is the mark, send stays optional (same as element picks)
    postSelection(null, { keepShot: false })
    const selected = picked
    // The composer used to open only AFTER the screenshot came back — so a capture
    // that never settles (debugger attached, 2026-07-29) cost the user the input
    // field entirely, with the toolbar hidden on top. Now the shot and the field
    // race: whichever is first opens it. Normal capture (~150 ms) still wins, so
    // the field appears once, with its picture already attached; a stuck capture
    // costs a blink, not the nudge.
    let opened = false
    const open = () => { if (!opened && picked === selected) { opened = true; openComposer(bbox) } }
    const grace = setTimeout(open, COMPOSER_GRACE)
    void (async () => {
      const shot = await captureRegion(bbox)
      clearTimeout(grace)
      if (picked !== selected) return
      open()
      if (shot) postSelection(shot)
      else notify('alert', 'No screenshot — nudge ships with the mark only')
    })()
  })

  // ---------- composer ----------
  // WHAT is marked — and, after a reload, whether the live element behind the
  // mark was found again. "finding element" while the app is still re-rendering,
  // "element gone" once the search gave up (the nudge then ships the frozen
  // context — losing the anchor must not cost the user the typed thought).
  function renderMeta() {
    if (multi.length > 1) return multiMeta()
    const m = composer.querySelector('.meta')
    const lost = !!picked && !picked.el && !picked.stroke
    const tag = picked?.stroke ? 'Region · ' : lost ? (relocating ? 'finding element · ' : 'element gone · ') : ''
    m.textContent = tag + (picked?.part ? picked.part.label + ' · ' : '') + (picked?.source || picked?.selector || '')
    m.classList.toggle('lost', lost && !relocating)
  }
  // place BESIDE the mark, tip pointing back at it (right side preferred)
  function placeComposer(anchorRect) {
    const W = Math.min(340, viewW() - 16, innerWidth - 16), GAP = 14
    composer.style.display = 'block'
    if (picked?.composerPosition) {
      composer.classList.add('moved')
      fitComposer(picked.composerPosition)
      return
    }
    composer.classList.remove('moved')
    const fitsRight = anchorRect.right + GAP + W <= window.innerWidth - 8
    const left = fitsRight ? anchorRect.right + GAP : Math.max(8, anchorRect.left - W - GAP)
    const top = Math.min(Math.max(8, anchorRect.top), window.innerHeight - 240)
    composer.classList.toggle('tip-left', fitsRight)  // composer right of mark -> tip on its left edge
    composer.classList.toggle('tip-right', !fitsRight)
    fitComposer({ x: left, y: top })
    // Growing drafts move upward at the viewport edge. Aim from the fitted
    // position and actual height, not the requested top or a fixed tip limit.
    const h = anchorRect.height ?? (anchorRect.bottom - anchorRect.top)
    const tip = composer.querySelector('.tip')
    const halfTip = tip.offsetHeight / 2
    const targetY = anchorRect.top + h / 2 - composer.offsetTop - composer.clientTop
    const tipY = Math.min(Math.max(16, targetY - halfTip), composer.clientHeight - tip.offsetHeight - 16)
    composer.style.setProperty('--tip-y', `${tipY}px`)
  }
  // A manually placed draft stays in viewport coordinates; the mark itself
  // still follows its content. Measure the grown textarea, not a fixed height.
  function fitComposer(position) {
    const x = Math.max(8, Math.min(position.x, Math.min(viewW(), innerWidth) - composer.offsetWidth - 8))
    const y = Math.max(8, Math.min(position.y, Math.min(viewH(), innerHeight) - composer.offsetHeight - 8))
    Object.assign(composer.style, { left: x + 'px', top: y + 'px' })
  }
  let composerDrag = null
  function moveComposer(e) {
    if (!composerDrag || e.pointerId !== composerDrag.id || !picked) return
    e.preventDefault()
    e.stopPropagation()
    picked.composerPosition = { x: e.clientX - composerDrag.x, y: e.clientY - composerDrag.y }
    placeComposer(picked.rect)
  }
  function endComposerDrag(e) {
    if (!composerDrag || (e?.pointerId != null && e.pointerId !== composerDrag.id)) return
    const id = composerDrag.id
    composerDrag = null
    composerGrip.classList.remove('dragging')
    window.removeEventListener('pointermove', moveComposer, true)
    window.removeEventListener('pointerup', endComposerDrag, true)
    window.removeEventListener('pointercancel', endComposerDrag, true)
    window.removeEventListener('blur', endComposerDrag, true)
    try { if (composerGrip.hasPointerCapture(id)) composerGrip.releasePointerCapture(id) } catch { /* context ended */ }
    if (picked?.composerPosition) {
      picked.composerPosition = { x: composer.offsetLeft, y: composer.offsetTop }
      saveSnap()
    }
  }
  function startComposerDrag(e) {
    if (!e.isPrimary || e.button !== 0 || !picked) return
    e.preventDefault()
    const r = composer.getBoundingClientRect()
    composerDrag = { id: e.pointerId, x: e.clientX - r.left, y: e.clientY - r.top }
    composerGrip.classList.add('dragging')
    window.addEventListener('pointermove', moveComposer, true)
    window.addEventListener('pointerup', endComposerDrag, true)
    window.addEventListener('pointercancel', endComposerDrag, true)
    window.addEventListener('blur', endComposerDrag, true)
    try { composerGrip.setPointerCapture(e.pointerId) } catch { /* window listeners remain the fallback */ }
  }
  composerGrip.addEventListener('lostpointercapture', endComposerDrag)
  const composerObserver = new ResizeObserver(() => {
    if (picked && composer.style.display === 'block') placeComposer(picked.rect)
  })
  composerObserver.observe(composer)
  // Fixed overlay coordinates belong to the viewport, not the picked element.
  // Re-read the live anchor after page OR nested-container scrolling. Only
  // move existing UI: opening it again would erase text/caret and send state.
  function regionPosition(el) {
    const rect = el?.isConnected ? el.getBoundingClientRect() : null
    const ownScroll = el && el !== document.scrollingElement && el !== document.body
    return { left: rect?.left ?? -scrollX, top: rect?.top ?? -scrollY,
      x: ownScroll ? el.scrollLeft || 0 : 0, y: ownScroll ? el.scrollTop || 0 : 0 }
  }
  function followRegion() {
    if (!picked?.stroke || !picked.el?.isConnected) return
    const next = regionPosition(picked.el)
    const previous = picked.regionAnchor || next
    const dx = next.left - previous.left - next.x + previous.x
    const dy = next.top - previous.top - next.y + previous.y
    picked.regionAnchor = next
    if (!dx && !dy) return
    const r = picked.rect
    picked.rect = { left: r.left + dx, top: r.top + dy, right: r.right + dx,
      bottom: r.bottom + dy, width: r.width, height: r.height }
    picked.stroke = picked.stroke.map(([x, y]) => [x + dx, y + dy])
    redrawStroke(picked.stroke)
    saveSnap()
  }
  let anchorFrame = 0
  function scheduleAnchor() {
    if (dead || anchorFrame || !picked || composer.style.display !== 'block') return
    anchorFrame = requestAnimationFrame(() => {
      anchorFrame = 0
      if (dead || !picked || composer.style.display !== 'block') return
      placeComposer(picked.rect) // also fit a draft whose live anchor disappeared
      if (picked.stroke) {
        // A region is anchored to the content beneath its centroid. Moving the
        // same stroke and rectangle keeps capture coordinates aligned too.
        if (picked.el && !picked.el.isConnected) {
          const replacement = findNode(picked.frozen)
          if (replacement && sameish(replacement, picked.frozen)) picked.el = replacement
          else return // do not silently attach a region to unrelated content
        }
        followRegion()
        placeComposer(picked.rect)
        return
      }
      if (!picked.el?.isConnected) {
        const replacement = findNode(picked.frozen)
        if (replacement && sameish(replacement, picked.frozen)) attachPicked(replacement)
        else {
          picked.el = null
          hl.classList.remove('on')
          layersRow.style.display = 'none'
          renderMeta()
          return
        }
      }
      const rect = markRect(picked)
      picked.rect = rect
      if (multi.length < 2 && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth)
        highlight(rect, undefined, true)
      else hl.classList.remove('on')
      placeComposer(rect)
    })
  }
  addEventListener('scroll', scheduleAnchor, { capture: true, passive: true })
  addEventListener('resize', scheduleAnchor)
  function openComposer(anchorRect) {
    mode = 'composing'
    document.documentElement.style.cursor = ''
    btnPick.classList.remove('active'); btnDraw.classList.remove('active')
    draw.classList.remove('on')
    renderMeta()
    if (picked.stroke || multi.length > 1) layersRow.style.display = 'none' // layer chips are a single-pick affordance
    else renderLayerChips()
    placeComposer(anchorRect)
    ta.value = ''
    ta.style.height = 'auto' // reset any grown height from a previous compose
    ta.focus()
    saveSnap()
  }
  composer.querySelector('.cancel').addEventListener('click', () => setMode('idle'))
  composer.querySelector('.send').addEventListener('click', send)
  // grow the textarea with its content up to the CSS max-height (then it scrolls),
  // so a longer nudge is fully visible while typing instead of a fixed peephole
  const autoGrow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px' }
  ta.addEventListener('input', () => { autoGrow(); saveSnap() }) // every keystroke is a candidate last word before a reload
  const composerKeyDown = (e) => {
    // Enter sends (empty = numbered mark), Shift+Enter inserts a newline —
    // same convention as the History amend input
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send() }
    e.stopPropagation()
  }
  inputKeyHandlers.set(ta, composerKeyDown)
  ta.addEventListener('keydown', composerKeyDown)

  // ---------- console + network excerpt from the MAIN-world hook ----------
  function getConsole() {
    return new Promise((res) => {
      const done = (e) => {
        removeEventListener('groundworks-nudge-console-res', done)
        clearTimeout(t)
        // Page events are untrusted. A malformed response must not clear the
        // fallback timer and leave this promise (and Send) pending forever.
        try {
          const entries = JSON.parse(e.detail || '[]')
          res(Array.isArray(entries) ? entries : [])
        } catch { res([]) }
      }
      const t = setTimeout(() => { removeEventListener('groundworks-nudge-console-res', done); res([]) }, 300)
      addEventListener('groundworks-nudge-console-res', done)
      dispatchEvent(new CustomEvent('groundworks-nudge-console-req'))
    })
  }

  // ---------- capture helpers ----------
  const nextFrames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
  const CAPTURE_TIMEOUT = 3000 // a real capture is ~150 ms; past this it is stuck, not slow
  const CAPTURE_GRACE = 350 // longest the overlay may stay hidden waiting for pixels
  let captureSeq = 0 // correlates each grab signal with the capture that asked for it
  const COMPOSER_GRACE = 350 // typing must not wait on a screenshot beyond one blink
  let captureBusy = false
  async function captureRegion(rect, { withHighlight = false } = {}) {
    if (captureBusy) return null // independent captures cannot share hide/restore ownership
    const PAD = 24
    const crop = {
      x: Math.max(0, rect.left - PAD),
      y: Math.max(0, rect.top - PAD),
      w: Math.min(window.innerWidth, rect.width + 2 * PAD),
      h: Math.min(window.innerHeight, rect.height + 2 * PAD),
    }
    // Do identity and active-tab admission while the overlay is still visible.
    // The subsequent 350 ms hide window is reserved for pixels, not worker wake.
    if (browserSource) {
      try {
        const ready = await boundedReply(chrome.runtime.sendMessage({ type: 'nudge-capture-ready', browserSource }))
        if (!ready?.ok) { console.warn('[groundworks-nudge] capture deferred:', ready?.error || 'source unavailable'); return null }
      } catch { return null }
    }
    if (captureBusy) return null // admission awaited the worker; another caller may have won
    captureBusy = true
    const focusWas = root.activeElement
    const caretWas = focusWas?.tagName === 'TEXTAREA' ? [focusWas.selectionStart, focusWas.selectionEnd] : null
    const hostVisibility = host.style.visibility
    host.style.visibility = 'hidden' // includes lasso tint, feed and open popovers
    const composerWas = composer.style.display
    composer.style.display = 'none'
    const pillWas = pill.style.display
    pill.style.display = 'none'
    const dotsWas = dots.style.display
    dots.style.display = 'none' // status dots don't belong in evidence shots
    // hiding the composer BLURS the textarea; the evidence loop can fire
    // mid-sentence, so remember the caret and put it back with the field
    hl.classList.add('instant') // transitions off: the box must be fully painted in the shot
    if (withHighlight) { highlight(rect); hl.querySelector('.chip').textContent = '' }
    else hl.classList.remove('on')

    // The overlay is hidden ONLY for the pixel grab — not for the whole round
    // trip, and never indefinitely. Three ways back, in order of preference:
    //   1. sw.js signals `nudge-grabbed` the moment captureVisibleTab resolves
    //      (~100 ms) — the crop/encode that follows needs no hiding,
    //   2. the grace timer, if that signal is late,
    //   3. the finally, if everything failed.
    // Whichever runs first wins; `restore` is idempotent.
    let restored = false
    let grabbedClean = false // did the grab land BEFORE we put the chrome back?
    const restore = () => {
      if (restored) return
      restored = true
      host.style.visibility = hostVisibility
      hl.classList.remove('on')
      hl.classList.remove('instant')
      pill.style.display = pillWas
      dots.style.display = dotsWas
      // The after-shot (evidence loop) is triggered by the BRIDGE — it can fire
      // while the user is typing into the composer. It used to hide the composer and
      // never put it back: the agent resolving some other nudge on this page made
      // the open input field disappear mid-sentence. Restore exactly what was there —
      // but ONLY our own hide: the lasso opens the composer on a grace timer while
      // this capture is still in flight, and that opening must win.
      if (composer.style.display === 'none') composer.style.display = composerWas
      if (focusWas?.isConnected && root.activeElement !== focusWas) {
        try {
          focusWas.focus({ preventScroll: true })
          if (caretWas) focusWas.setSelectionRange(caretWas[0], caretWas[1])
        } catch { /* element went away mid-capture */ }
      }
      if (mode === 'composing' && picked && !picked.stroke) highlight(picked.el ? markRect(picked) : picked.rect)
    }
    const token = `cap_${documentToken}_${++captureSeq}`
    const onGrabbed = (msg) => { if (msg?.type === 'nudge-grabbed' && msg.token === token) { grabbedClean = !restored; restore() } }
    chrome.runtime.onMessage.addListener(onGrabbed)
    const graceTimer = setTimeout(restore, CAPTURE_GRACE)

    let out = null
    try {
      await boundedReply(nextFrames(), CAPTURE_TIMEOUT)
      // TIMEOUT + the restore paths above make the overlay independent of the
      // screenshot. captureVisibleTab does not always settle: with a debugger
      // attached to the tab (BrowserTools MCP, 2026-07-29) it neither resolves nor
      // throws, so sw.js never answers and this await hung FOREVER — toolbar
      // hidden, composer never opened, and an EMPTY console to debug it with.
      // A shot is a nice-to-have; the chrome the user works with is not.
      const res = await Promise.race([
        chrome.runtime.sendMessage({ type: 'nudge-capture', token, rect: crop, vw: window.innerWidth, vh: window.innerHeight, dpr: window.devicePixelRatio, browserSource }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('capture timed out (debugger attached?)')), CAPTURE_TIMEOUT)),
      ])
      if (res?.ok) out = res
      else console.warn('[groundworks-nudge] capture failed:', res?.error)
    } catch (err) { console.warn('[groundworks-nudge] capture failed:', err) }
    finally {
      clearTimeout(graceTimer)
      chrome.runtime.onMessage.removeListener(onGrabbed)
      restore()
      captureBusy = false
    }
    // A grab that landed after the chrome was already back has the toolbar in
    // frame. Evidence with our own UI baked into it is worse than no evidence —
    // drop it rather than ship a picture that misleads the agent.
    if (out && !grabbedClean) {
      console.warn('[groundworks-nudge] capture discarded: grabbed after the overlay was restored')
      out = null
    }
    return out
  }

  // ---------- send (with offline queue) ----------
  const queueRequest = (action, fields = {}) => chrome.runtime.sendMessage({ type: 'nudge-queue', action, ...fields })
  // The background owns ordering/storage, but sends through a local page's
  // content world so the bridge retains its exact loopback Origin boundary.
  // In particular this is not an arbitrary privileged HTTP proxy.
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type === 'nudge-queue-delivered') {
      if (sender.id !== chrome.runtime.id || message.url !== location.href || !/^nudge_\d+$/.test(message.receipt?.id || '')) return
      const { id, withdrawn } = message.receipt
      notify('check', withdrawn ? `${id} was already withdrawn` : message.hasText ? `${id} delivered` : `${id} marked`)
      return
    }
    if (message?.type !== 'nudge-queue-http') return
    if (sender.id !== chrome.runtime.id || ![
      `${HTTP}/.identity`, `${HTTP}/comments`,
    ].includes(message.url) || !(
      message.url === `${HTTP}/.identity` && message.method === 'GET' ||
      message.url === `${HTTP}/comments` && message.method === 'POST'
    )) { reply({ ok: false, status: 403, body: { error: 'queue_transport_rejected' } }); return }
    fetch(message.url, {
      method: message.method, headers: message.method === 'POST' ? { 'Content-Type': 'application/json' } : {},
      ...(message.method === 'POST' ? { body: message.body } : {}), signal: AbortSignal.timeout(8000),
    }).then(async response => reply({ ok: response.ok, status: response.status, body: await response.json().catch(() => null) }))
      .catch(() => reply({ ok: false, status: 0, body: { error: 'bridge_offline' } }))
    return true
  })
  const queueReason = reason => ({
    bridge_offline: 'Bridge offline', idempotency_unavailable: 'Bridge upgrade required for safe delivery',
    legacy_delivery_unknown: 'Older queued prompt needs review; prior delivery is unknown',
    retry_expired: 'Queued prompt expired; review before sending again',
    storage_unavailable: 'Queue storage unavailable', queue_full: 'Queue full',
  })[reason] || `Delivery pending: ${reason || 'connection unavailable'}`
  let pendingSubmission = null
  let pendingRestore = null
  const retryStorageKey = () => browserSource ? `nudgeDraftRetry-${browserSource.tab}` : null
  async function restorePendingSubmission() {
    const restore = pendingRestore
    if (!restore || restore.target !== picked) return true
    if (pendingSubmission?.target === picked && pendingSubmission.ref === restore.ref) return true
    // Retry storage reads after transient startup failures. An extension restart
    // can replace the privileged tab token; the private random reference still
    // identifies the exact original payload without creating a new submission.
    const key = retryStorageKey()
    if (!key) return false
    const matches = entry => entry?.ref === restore.ref && entry.payload?.text === restore.text &&
      samePage(entry.payload?.url || '')
    let entry = (await boundedReply(chrome.storage.local.get(key)))[key]
    if (!matches(entry)) {
      const stored = await boundedReply(chrome.storage.local.get(null))
      entry = Object.entries(stored).find(([name, value]) => name.startsWith('nudgeDraftRetry-') && matches(value))?.[1]
    }
    if (!entry || !matches(entry) || picked !== restore.target) return false
    pendingSubmission = { target: restore.target, payload: entry.payload, ref: entry.ref, durable: true }
    return true
  }
  // the 5s orphan check leaves a WINDOW: an event can fire on a freshly
  // invalidated context before `dead` flips (bit us 2026-07-05:
  // "Uncaught: Extension context invalidated at flushQueue/onVisibility")
  const alive = () => { try { chrome.runtime.getURL(''); return true } catch { return false } }
  async function flushQueue() {
    // Visibility avoids redundant requests, not races: the background owns ALL
    // queue mutations and serializes requests from multiple visible windows.
    if (dead || document.hidden || !alive()) return
    try {
      const result = await queueRequest('flush')
      const sent = result?.delivered?.filter(item => !item.withdrawn).length || 0
      if (sent) notify('check', `${sent} queued nudge${sent > 1 ? 's' : ''} sent`)
      if (result?.reason && result.entries?.length) notify('alert', queueReason(result.reason))
    } catch { /* context ended; durable background queue remains */ }
  }

  // Fallback when the worker does not answer. Only an idempotent bridge may
  // receive it; an older bridge could store a retried payload twice.
  async function submitDirect(payload) {
    if (bridgeCapabilities.submissionIdempotency !== 1) throw new Error('Bridge idempotency unknown')
    const response = await fetch(`${HTTP}/comments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(8000),
    })
    const body = await response.json().catch(() => null)
    if (response.status === 409) return { ok: false, error: 'submission_conflict' }
    if (!response.ok || !/^nudge_\d+$/.test(body?.id || '')) throw new Error(`Direct delivery failed: HTTP ${response.status}`)
    return { ok: true, queued: false, id: body.id, withdrawn: body.withdrawn === true }
  }

  async function send() {
    if (!picked || composer.querySelector('.send').disabled) return
    const btn = composer.querySelector('.send')
    btn.disabled = true // acquire before any await; double-click is one submission
    try {
      await sendDraft()
    } catch {
      notify('alert', 'Send interrupted — draft kept; check History before retrying')
    } finally {
      btn.disabled = false
    }
  }

  async function sendDraft() {
    // A new submission must not race initial privileged identity registration.
    // Retry a failed registration using the privileged worker; never invent a
    // page-controlled tab token.
    await sourceReady
    if (!await ensureSource()) {
      notify('alert', 'Tab registration unavailable — prompt kept; try sending again')
      return
    }
    if (pendingRestore?.target === picked && !await restorePendingSubmission().catch(() => false)) {
      notify('alert', 'Previous delivery state unavailable — review History before creating a new prompt')
      return
    }
    if (!picked) return
    // Empty send = NUMBERED MARK (0.20.0, reverses the 0.10.0 pure-mark rule):
    // the nudge's number is the referent for chat — the user marks fast in the
    // browser, then prompts in the owning Agent session. The watcher wake
    // line flags it as reference-only, the skill does not work it unprompted.
    const target = picked
    let r
    if (target.stroke) {
      followRegion()
      r = target.rect // current viewport coordinates of the anchored region
    } else {
      // Re-read the rect (page may have scrolled) - but editors like ProseMirror
      // re-render nodes, leaving the picked element detached (rect = 0/0/0/0);
      // a mark restored after a page reload may have no element at all.
      // Fallback chain: live element -> re-resolved selector -> pick-time rect.
      r = target.el ? markRect(target) : target.rect
      if (r.width < 2 && r.height < 2 && !target.part) {
        try {
          const fresh = document.querySelector(target.selector)
          if (fresh) { target.el = fresh; r = fresh.getBoundingClientRect() }
        } catch { /* invalid selector - keep fallback */ }
      }
      if (r.width < 2 && r.height < 2) r = target.rect
    }
    const rect = { left: r.left, top: r.top, width: r.width || (r.right - r.left), height: r.height || (r.bottom - r.top) }
    // Screenshot ONLY for the Freeform (lasso) tool (region = pixels). Element nudges
    // ship DOM context only — faster, lighter, no overlay flicker.
    const annotations = target.stroke ? [{ type: 'lasso', points: target.stroke.map(point => [...point]) }] : null
    const res = target.stroke ? await captureRegion(rect, { withHighlight: false }) : null
    let payload = {
      text: ta.value.trim(),
      author,
      url: location.href,
      title: document.title,
      viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
      ua: navigator.userAgent, // browser/OS for the report (industry-standard context)
      target: {
        ...contextOf(target),
        rect: { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
      },
      targets: multiTargets() || null, // Shift-collected co-targets of ONE prompt
      annotations,
      context: pageContext(), // the units the page says it is showing
      console: await getConsole(),
      screenshot: res?.dataUrl || null,
      screenshotFull: res?.fullDataUrl || null,
      browserSource,
      selectionGeneration: target.generation,
      submissionId: crypto.randomUUID().replaceAll('-', ''),
      submissionCreatedAt: new Date().toISOString(),
    }
    // A lost RPC acknowledgement is ambiguous. Retrying unchanged work must
    // retain its entire payload (including captured pixels), not mint a token.
    if (pendingSubmission?.target === target && pendingSubmission.payload.text === payload.text)
      payload = pendingSubmission.payload
    else pendingSubmission = { target, payload, ref: crypto.randomUUID().replaceAll('-', '') }
    // Preserve the exact retry before crossing the RPC boundary. A reload after
    // server commit but before acknowledgement must not mint a second logical
    // submission. Quota failure is visible and never consumes the draft.
    try {
      const key = retryStorageKey()
      if (!key) throw new Error('Source identity unavailable')
      await boundedReply(chrome.storage.local.set({ [key]: { ref: pendingSubmission.ref, payload } }))
      pendingSubmission.durable = true
      if (!saveSnapNow()) throw new Error('Draft reference unavailable')
    } catch {
      notify('alert', 'Retry storage unavailable — prompt kept; nothing sent')
      return
    }
    try {
      let result
      try {
        result = await boundedReply(queueRequest('submit', { payload }), 5000)
      } catch (error) {
        // No answer from the queue owner (suspended, restarting or stalled
        // worker). The bridge deduplicates by submissionId, so posting the
        // same payload directly is safe: a late queue delivery replays the
        // same receipt instead of creating a second nudge.
        console.warn('[groundworks-nudge] queue worker did not acknowledge; delivering directly', error)
        result = await submitDirect(payload)
      }
      if (!result?.ok) {
        notify('alert', `${queueReason(result?.error)} — prompt kept`)
        return
      }
      pendingSubmission = null
      const id = result.id
      // the moment of truth: tell the user what actually happens to this prompt.
      // A pull owner (CLI) is live but won't START on its own — say so, or the
      // green icon's "agent working" would be a lie (user feedback: nudges "don't arrive").
      if (result.queued && result.reason === 'delivery_pending') notify('clock', 'Saved in queue — delivery in progress')
      else if (result.queued) notify('alert', `${queueReason(result.reason)} — queued; see status`)
      else if (result.withdrawn) notify('clock', `${id} was already withdrawn`)
      else if (!payload.text) notify('check', `${id} marked`)
      else if (agentLive && agentWake === 'pull') notify('clock', `${id} received · arrives with the next message`)
      else if (agentLive) notify('send', `${id} — agent working`)
      else notify('clock', `${id} saved — no agent`)
      if (target.stroke && !payload.screenshot) notify('alert', 'No screenshot — nudge ships with the mark only')
      // team rollout: anonymous nudges are useless in a shared store — hint ONCE
      if (!author) {
        chrome.storage.local.get('nudgeAuthorHinted', (v) => {
          if (v.nudgeAuthorHinted) return
          chrome.storage.local.set({ nudgeAuthorHinted: true })
          notify('clock', 'Tip: set your name in Options — nudges are anonymous')
        })
      }
    } catch (error) {
      console.warn('[groundworks-nudge] delivery not acknowledged', error)
      notify('alert', 'Delivery not acknowledged — prompt kept; retry safely')
      return
    }
    if (picked === target) setMode('idle')
    // Clear the acknowledged draft reference durably BEFORE removing its
    // private retry payload. A reload can now neither duplicate the send nor
    // restore a reference whose only copy was prematurely discarded.
    if (saveSnapNow()) {
      try { await boundedReply(chrome.storage.local.remove(retryStorageKey())) } catch { /* bounded worker cleanup retries later */ }
    }
  }

  // feedback feed: small chips top right, Lucide icons, fade out on their own.
  // Kinds: sent (send), done (check), queued (clock), warn (triangle-alert).
  const FEED_ICONS = { // official Lucide path geometry, 24x24 viewBox (current set, matching the toolbar glyphs)
    send: '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 20h16a2 2 0 0 0 1.73-2Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  }
  function notify(kind, text, host) {
    if (tucked()) return // a quiet page says it in its own words while the toolbar is out of sight
    const item = document.createElement('div')
    item.className = `item ${kind === 'alert' || kind === 'clock' ? 'warn' : 'ok'}`
    item.innerHTML = `<svg viewBox="0 0 24 24">${FEED_ICONS[kind] || FEED_ICONS.check}</svg><span class="feed-text"></span><span class="feed-host"></span>`
    item.querySelector('.feed-text').textContent = text
    const fh = item.querySelector('.feed-host') // localhost as a clean pill, never inline text
    if (host) fh.textContent = host; else fh.remove()
    placeFeed() // anchor under the toolbar at its CURRENT position before showing
    feed.appendChild(item)
    while (feed.children.length > 4) feed.firstChild.remove() // unobtrusive: short list
    requestAnimationFrame(() => item.classList.add('show'))
    setTimeout(() => { item.classList.add('bye'); setTimeout(() => item.remove(), 300) }, 4500)
  }

  // ---------- declared send: the PAGE owns the choice, Nudge carries it ----------
  // A generic DOM contract, not an adapter. A page that lets the user choose
  // among its own things (variants, records, cards) renders the choice itself
  // and marks its send control; Nudge only delivers it to the owning agent.
  //   data-nudge-unit="<kind>"          one thing the page offers (free token)
  //   data-nudge-unit-id="<stable id>"  its identity (required)
  //   data-nudge-unit-label="<label>"   what the agent and the queue call it
  //   data-nudge-unit-selected          it is part of the user's choice
  //   data-nudge-unit-current           the page is showing it right now
  //   data-nudge-send="<intent id>"     a button: sends the selected units
  //   data-nudge-send-label="<label>"   the intent's words (else the button text)
  //   data-nudge-text                   a field whose value is the prompt
  //   data-nudge-scope                  optional: where selection and text live
  // Only a TRUSTED click sends: a script on the page cannot hand the agent work
  // the user never asked for. Nudge reports back on the button
  // (data-nudge-state = sending | sent | queued | failed) and dispatches
  // `groundworks-nudge:sent` on it with a JSON string as detail.
  const UNIT_KIND = /^[A-Za-z0-9_.:-]{1,64}$/
  const INTENT_ID = /^[A-Za-z0-9_-]{1,32}$/
  function unitOf(node) {
    if (!node?.matches?.('[data-nudge-unit]')) return null
    const kind = node.getAttribute('data-nudge-unit') || ''
    const id = (node.getAttribute('data-nudge-unit-id') || '').trim().slice(0, 200)
    if (!UNIT_KIND.test(kind) || !id) return null
    const label = (node.getAttribute('data-nudge-unit-label') || '').trim().replace(/\s+/g, ' ').slice(0, 200) || textOf(node).slice(0, 80) || id
    return { kind, id, label }
  }
  function unitsIn(scope, attr, max) {
    const out = []
    for (const n of scope.querySelectorAll(`[data-nudge-unit][${attr}]`)) {
      const u = unitOf(n)
      if (u && !out.some(o => o.u.id === u.id)) out.push({ u, n })
      if (out.length >= max) break
    }
    return out
  }
  // what the page says it is showing: travels with every nudge on it, so a
  // nudge on a heading still names the variant (or record) it belongs to
  const pageContext = () => { const c = unitsIn(document, 'data-nudge-unit-current', 4).map(x => x.u); return c.length ? c : null }
  let declaredBusy = false
  function declaredReport(btn, state, detail) {
    btn.setAttribute('data-nudge-state', state)
    try { btn.dispatchEvent(new CustomEvent('groundworks-nudge:sent', { bubbles: true, detail: JSON.stringify({ state, ...detail }) })) } catch { /* page gone */ }
  }
  // a quiet page reports in its own words; Nudge's toasts would only repeat it
  const say = (kind, text) => { if (!quietPage()) notify(kind, text) }
  function onDeclaredSend(e) {
    if (!e.isTrusted || e.button !== 0 || mode === 'off' || inOverlay(e)) return
    const back = e.target instanceof Element && e.target.closest('[data-nudge-withdraw]')
    if (back) { withdrawDeclared(back); return }
    const btn = e.target instanceof Element && e.target.closest('[data-nudge-send]')
    if (!btn || btn.disabled) return
    sendDeclared(btn).catch((error) => {
      console.warn('[groundworks-nudge] declared send failed', error)
      declaredReport(btn, 'failed', { reason: 'error' })
      say('alert', 'Send failed — nothing delivered')
    }).finally(() => { declaredBusy = false })
  }
  // A registration lost to a busy machine or a navigation race is tried again
  // on its own (2026-12-03): until then the tab cannot send, and the page that
  // owns the choice would go on naming a listening agent.
  const SOURCE_RETRY_MS = [1000, 2000, 4000, 8000, 15000]
  let sourceTimer = null
  let sourceTries = 0
  async function keepSource() {
    clearTimeout(sourceTimer)
    sourceTimer = null
    if (dead) return
    if (await ensureSource()) {
      sourceTries = 0
      // the bridge learnt this tab without its identity; tell it again
      try { if (sock?.readyState === 1) sock.send(JSON.stringify({ type: 'hello', url: location.href, browserSource })) } catch { /* connection changed */ }
    } else if (!dead) {
      sourceTimer = setTimeout(keepSource, SOURCE_RETRY_MS[Math.min(sourceTries++, SOURCE_RETRY_MS.length - 1)])
    }
    emitStatus()
  }
  // One click waits for a slow registration instead of failing on the first miss.
  async function sourceWithin(ms) {
    const until = Date.now() + ms
    while (!await ensureSource()) {
      if (dead || Date.now() >= until) return null
      await new Promise(done => setTimeout(done, 700))
    }
    return browserSource
  }
  async function sendDeclared(btn) {
    if (declaredBusy) return
    declaredBusy = true
    const scope = btn.closest('[data-nudge-scope]') || document
    const chosen = unitsIn(scope, 'data-nudge-unit-selected', 12)
    if (!chosen.length) { declaredReport(btn, 'failed', { reason: 'nothing_selected' }); return }
    const id = btn.getAttribute('data-nudge-send') || ''
    const label = (btn.getAttribute('data-nudge-send-label') || textOf(btn)).slice(0, 40)
    const intent = INTENT_ID.test(id) && label ? { id, label } : null
    const field = scope.querySelector('[data-nudge-text]')
    const text = (field && 'value' in field ? field.value : '').trim()
    declaredReport(btn, 'sending', {})
    await sourceReady
    if (!await sourceWithin(12000)) { declaredReport(btn, 'failed', { reason: 'source', detail: sourceError }); say('alert', 'Tab registration unavailable — try again'); return }
    const ctx = (n) => { const selector = cssPath(n); const r = n.getBoundingClientRect(); return { ...elementContext(n, selector, sourceHint(n)), rect: { x: r.left, y: r.top, w: r.width, h: r.height } } }
    const payload = {
      text, author,
      url: location.href, title: document.title,
      viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
      ua: navigator.userAgent,
      target: ctx(chosen[0].n),
      targets: chosen.length > 1 ? chosen.map(c => ctx(c.n)) : null,
      annotations: null,
      units: chosen.map(c => c.u),
      intent,
      context: pageContext(),
      console: null, screenshot: null, screenshotFull: null,
      browserSource,
      submissionId: crypto.randomUUID().replaceAll('-', ''),
      submissionCreatedAt: new Date().toISOString(),
    }
    let result
    try { result = await boundedReply(queueRequest('submit', { payload }), 5000) }
    catch { result = await submitDirect(payload) } // same submissionId: the bridge deduplicates
    if (!result?.ok) { declaredReport(btn, 'failed', { reason: result?.error || 'rejected' }); say('alert', `${queueReason(result?.error)} — nothing delivered`); return }
    const what = `${result.id} · ${intent?.label || 'Nudge'}`
    const stored = allPins.find(pin => pin.id === result.id)
    const delivery = stored ? declaredDelivery(stored) : { agent: null, wake: null }
    if (result.queued) say('clock', `${what} — queued; see status`)
    else if (delivery.wake === 'pull') say('clock', `${what} — arrives with the next message`)
    else if (delivery.wake === 'push') say('send', `${what} — sent to ${delivery.agent}`)
    else say('clock', `${what} — saved; see status`)
    declaredReport(btn, result.queued || !agentLive ? 'queued' : 'sent', {
      id: result.id, label: labelFor(result.id), agent: agentLive, recipient: delivery.agent, wake: delivery.wake,
    })
  }
  const labelFor = (id) => { const p = allPins.find(x => x.id === id); return p ? numOf(p) : null }
  // ---------- declared status: what became of the page's own nudges ----------
  // Every change of the nudge list or the agent's presence is told to the page as
  // `groundworks-nudge:status` on document (detail: JSON string) for the nudges
  // that carry units on this page: waiting (no agent listens), received (a pull
  // agent gets it with its next message), working (a live agent has it), done.
  // `pickedUpAt` (bridge 0.24.0) says the agent has read it; the state words stay
  // as they were, so a page that predates the field keeps working.
  // A withdrawn nudge simply leaves the list. The page may ask again with
  // `groundworks-nudge:status-request` (it mounted after the last report).
  let lastStatus = ''
  function declaredDelivery(pin) {
    const live = wsOk && agentLive
    if (!pin?.owner?.session) return { agent: live ? splitLabel(agentLabel || 'Agent').name : null, wake: live ? agentWake : null }
    const watcher = wsOk ? agents.find(agent => agent.session === pin.owner.session) : null
    return { agent: splitLabel(pin.owner.label || 'Agent').name, wake: watcher?.wake ?? null }
  }
  function declaredStatus() {
    const route = declaredDelivery()
    const nudges = allPins.filter(p => p.units?.length && samePage(p.url) && (p.status === 'open' || p.status === 'resolved')).slice(-20).map(p => {
      const { agent, wake } = declaredDelivery(p)
      return {
        id: p.id, label: numOf(p), intent: p.intent || null, text: p.text || '', units: p.units.map(u => ({ id: u.id, label: u.label })),
        createdAt: p.createdAt, resolvedAt: p.resolvedAt || null, pickedUpAt: p.pickedUpAt || null, amendments: p.amendments?.length || 0,
        agent, state: p.status === 'resolved' ? 'done' : wake === 'push' ? 'working' : wake === 'pull' ? 'received' : 'waiting',
      }
    })
    // `source`: whether this tab is registered, without which no send leaves it
    const source = browserSource ? 'ready' : sourceError ? 'failed' : 'pending'
    return { ready: mode !== 'off', source, bridge: wsOk, ...route, nudges }
  }
  function emitStatus(force = false) {
    // updatePill runs during start-up too, before every list below exists
    try {
      if (dead) return
      const detail = JSON.stringify(declaredStatus())
      if (!force && detail === lastStatus) return
      lastStatus = detail
      document.dispatchEvent(new CustomEvent('groundworks-nudge:status', { detail }))
    } catch { /* not started yet, or the page is gone */ }
  }
  function onStatusRequest() { emitStatus(true); if (!browserSource && !sourceRequest && !sourceTimer) keepSource() }
  // `data-nudge-withdraw="<nudge id>"`: a trusted click pulls one of this page's
  // open declared nudges back (the same withdrawal as the History ×), so the page
  // can offer to change it. Reported as `groundworks-nudge:withdrawn` on document.
  async function withdrawDeclared(btn) {
    const id = btn.getAttribute('data-nudge-withdraw') || ''
    const p = allPins.find(x => x.id === id && x.status === 'open' && x.units?.length && samePage(x.url))
    // on document: the page usually repaints the button away before the bridge answers
    const report = (detail) => { try { document.dispatchEvent(new CustomEvent('groundworks-nudge:withdrawn', { detail: JSON.stringify({ id, ...detail }) })) } catch { /* page gone */ } }
    if (!p) { report({ ok: false, reason: 'not_open' }); return }
    try {
      const r = await fetch(`${HTTP}/comments/${id}`, { method: 'DELETE' })
      const body = await r.json().catch(() => ({}))
      report({ ok: r.ok, notified: !!body.notified, agent: body.agent || null })
    } catch { report({ ok: false, reason: 'bridge' }) }
  }

  // ---------- resolve-with-proof: after-screenshot on request ----------
  const afterAttempted = new Set()
  const afterInFlight = new Set()
  const afterRetryTimers = new Map()
  const latestAfterRequests = new Map()
  async function captureAfter(pin, requestId = null, attempt = 0, registerRequest = true) {
    if (dead || !pin || afterAttempted.has(pin.id)) return
    if (pin.browserSource && (!requestId || bridgeCapabilities.sourceBoundEvidence !== 1)) return
    // A focus/route hello replaces the bridge's private token. Preserve that
    // newest request even when its predecessor is still capturing pixels;
    // dropping it here would retry only a permanently invalid token forever.
    if (requestId && attempt === 0 && registerRequest) latestAfterRequests.set(pin.id, { pin, requestId })
    if (requestId && latestAfterRequests.get(pin.id)?.requestId !== requestId) return
    if (afterInFlight.has(pin.id) || document.hidden || !samePage(pin.url)) return
    clearTimeout(afterRetryTimers.get(pin.id)); afterRetryTimers.delete(pin.id)
    afterInFlight.add(pin.id)
    try {
    let rect = null
    try { const n = !pin.isRegion && document.querySelector(pin.target?.selector || ''); if (n) { n.scrollIntoView({ block: 'center' }); await new Promise(r => setTimeout(r, 250)); rect = n.getBoundingClientRect() } } catch { /* bad selector */ }
    if ((!rect || (rect.width < 2 && rect.height < 2)) && pin.target?.rect)
      rect = { left: pin.target.rect.x, top: pin.target.rect.y, width: pin.target.rect.w, height: pin.target.rect.h }
    if (!rect || (rect.width < 2 && rect.height < 2)) return
    const res = await captureRegion(rect)
    if (!res?.dataUrl) return
    if (requestId && latestAfterRequests.get(pin.id)?.requestId !== requestId) return
    try {
      const response = await fetch(`${HTTP}/comments/${pin.id}/after`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ screenshot: res.dataUrl, requestId, browserSource }),
      })
      if (response.ok && (await response.json()).ok) afterAttempted.add(pin.id)
    } catch { /* bridge gone mid-flight */ }
    } finally {
      afterInFlight.delete(pin.id)
      const latest = latestAfterRequests.get(pin.id)
      if (afterAttempted.has(pin.id)) latestAfterRequests.delete(pin.id)
      // Coalesce any number of superseding hellos into exactly one next
      // capture. Never post pixels under an obsolete request/document token.
      if (!dead && latest && latest.requestId !== requestId && !afterAttempted.has(pin.id) && !document.hidden && samePage(latest.pin.url)) {
        afterRetryTimers.set(pin.id, setTimeout(() => captureAfter(latest.pin, latest.requestId, 0, false), 0))
        return
      }
      // Chrome rate-limits visible-tab capture; the lasso preview and Send may
      // consume that budget immediately before resolve. Retry the SAME private
      // request, bounded below its 30s lease, with the UI fully restored.
      if (!dead && requestId && !afterAttempted.has(pin.id) && !document.hidden && attempt < 3)
        afterRetryTimers.set(pin.id, setTimeout(() => captureAfter(pin, requestId, attempt + 1), 1000))
    }
  }

  // ---------- prompt tracking ----------
  // Product change 2026-07-05: open prompts SHOULD stay subtly visible —
  // one small amber status dot per marked element while the prompt is open
  // (disappears on resolve/discard). Still no popovers/threads on the page;
  // the queue popover is the management surface (labels + discard ×). Evidence
  // capture stays: on resolve the same region is re-shot invisibly.
  let pagePins = [] // open nudges on THIS route (badge count + dots)
  let pageDone = [] // resolved nudges on THIS route — history in the queue popover
  let allPins = [] // last full list from the bridge — refiltered on SPA navigation
  const samePage = (u) => {
    try { const a = new URL(u), b = new URL(location.href); return a.origin === b.origin && a.pathname === b.pathname && a.hash === b.hash } catch { return false }
  }
  // resolve feedback: when the agent finishes a prompt, close the loop right here
  // in the page — the user must not have to switch to the Agent to know it's done
  const knownStatus = new Map()
  let statusSeeded = false
  // screenshots are data-URLs of megabyte size — the session snapshot keeps the
  // list WITHOUT them (it only feeds badge, dots and History until the WS answers)
  const stripShots = ({ screenshot, screenshotAfter, browserSource, afterBrowserSource, ...p }) => p
  function acceptPins(all) {
    allPins = all
    pinCache = all.slice(-150).map(stripShots)
    pagePins = all.filter(p => samePage(p.url) && p.status === 'open')
    pageDone = all.filter(p => samePage(p.url) && p.status === 'resolved').slice(-8).reverse()
    updatePill()
    emitStatus()
    renderDots()
    // the History popover was open when the reload hit — reopen it, but only on
    // the first list (never pop it up minutes later out of nowhere)
    if (queueWanted) { queueWanted = false; if (pagePins.length) showQueue() }
    saveSnap()
    for (const p of all) {
      if (statusSeeded && knownStatus.get(p.id) === 'open' && p.status === 'resolved' && samePage(p.url))
        notify('check', `${p.id} done`)
      knownStatus.set(p.id, p.status)
      // evidence backlog: resolved LASSO prompts on this page that still lack
      // their after-shot (elements are DOM-only — no before, no after)
      if (!p.browserSource && p.status === 'resolved' && p.screenshot && !p.screenshotAfter && samePage(p.url)) captureAfter(p)
    }
    statusSeeded = true
  }
  // SPA navigation (estimate routes via location.hash): refilter the badge count
  addEventListener('hashchange', () => acceptPins(allPins))
  addEventListener('popstate', () => acceptPins(allPins))

  // ---------- session dropdown (who owns the wake channel) ----------
  const sinceAge = (t) => {
    const m = Math.max(0, Math.round((Date.now() - t) / 60000))
    return m < 60 ? `${m} min` : `${Math.round(m / 60)} h`
  }
  // The user names each worktree's session with its localhost port ("Estimate
  // Templates :5175"). Split that suffix off so the name renders clean and the
  // port becomes its own right-aligned tag.
  function splitLabel(label) {
    const m = /^(.*?)\s*:(\d{2,5})\s*$/.exec(label || '')
    return m ? { name: m[1], port: m[2] } : { name: label || '', port: '' }
  }
  function renderWhoMenu() {
    const list = whoMenu.querySelector('.w-list')
    list.innerHTML = ''
    for (const a of agents) {
      const row = document.createElement('div')
      row.className = 'w-row' + (a.owner ? ' is-owner' : '')
      // a.session (shown as id8) is the un-collidable key: the arm report in the
      // chat prints the same id, so the user matches chat ↔ dropdown 1:1 even when
      // two sessions share a label
      // wake mode per row: "Auto" starts on its own; "Pull" arrives with the next
      // Agent prompt. The user picks the owner knowing which capability it has.
      const wakeTag = a.wake === 'pull' ? 'Pull' : a.wake === 'push' ? 'Auto' : null
      const l2 = [a.project, a.branch ? `@ ${a.branch}` : null, a.runtime, a.surface || a.host, wakeTag, `up ${sinceAge(a.since)}`, a.session?.slice(0, 8) || null].filter(Boolean).join(' · ')
      row.innerHTML = '<div class="w-line1"><span class="w-name"></span><span class="w-host"></span></div><div class="w-line2"></div><div class="w-line3"></div>'
      const parts = splitLabel(a.label)
      row.querySelector('.w-name').textContent = (a.owner ? '● ' : '') + parts.name
      // localhost as a subtle right-aligned tag on each session row (2026-07-07)
      const wh = row.querySelector('.w-host')
      if (parts.port) wh.textContent = `localhost:${parts.port}`; else wh.remove()
      row.querySelector('.w-line2').textContent = l2
      const l3 = row.querySelector('.w-line3')
      if (a.firstMsg) l3.textContent = `“${a.firstMsg}…”`
      else l3.remove()
      row.addEventListener('click', async () => {
        try {
          // route THIS localhost (location.host) to the chosen agent — parallel
          // dev servers each get their own agent (session id is stable across re-arms)
          const r = await fetch(`${HTTP}/agent/owner`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pid: a.pid, session: a.session, host: location.host }) })
          const s = splitLabel(a.label)
          if (r.ok) notify('check', `→ ${s.name}`, s.port ? `localhost:${s.port}` : '')
          else notify('alert', `${s.name} no longer active`) // gone since the list was drawn — never claim success
        } catch { notify('alert', 'Bridge offline') }
        whoMenu.classList.remove('on')
      })
      list.appendChild(row)
    }
  }
  pill.querySelector('.who').addEventListener('click', (e) => {
    e.stopPropagation()
    if (whoMenu.classList.contains('on')) { whoMenu.classList.remove('on'); return }
    hideQueue(); statusMenu.classList.remove('on') // only one popover open at a time
    renderWhoMenu()
    anchorPopover(whoMenu, pill.querySelector('.who'), 460) // 460 = .who-menu width in styles.js
    whoMenu.classList.add('on')
  })

  // ---------- status hint (click on the status dot) ----------
  // The dot is honest but mute: a click turns it into a one-line guide for the
  // CURRENT state. It NEVER arms/wakes from the browser (that's the opt-in fence);
  // it only tells the user what the state means and what to do next.
  function renderStatusMenu() {
    const head = statusMenu.querySelector('.q-head')
    const body = statusMenu.querySelector('.sm-body')
    const name = agentLabel ? splitLabel(agentLabel).name : '?'
    if (!wsOk) {
      head.textContent = 'Bridge unreachable'
      body.innerHTML = NUDGE_PLATFORM.nativeAutostart
        ? 'No connection to the bridge. Focus the browser or run <b>/groundworks-nudge</b> in the agent session.'
        : 'No connection to the bridge. Start the local bridge, then run <b>/groundworks-nudge</b> in the agent session.'
    } else if (!agentLive) {
      head.textContent = 'No agent active'
      body.innerHTML = 'Nudges are stored, but no agent session is responding. Run <b>/groundworks-nudge</b> in the session that should take them.'
    } else if (agentWake === 'pull') {
      head.textContent = `Agent active: ${name} · pull`
      body.innerHTML = 'Stored — the nudge reaches the agent session with your next message, not on its own.'
    } else {
      head.textContent = `Agent active: ${name}`
      body.innerHTML = 'Live: new nudges wake the agent automatically.'
    }
    queueRequest('status').then(result => {
      if (!result?.ok || !result.entries.length || !body.isConnected) return
      for (const entry of result.entries) {
        const row = document.createElement('p')
        row.textContent = `${entry.text || 'Mark'} — ${queueReason(entry.pending)} `
        const discard = document.createElement('button')
        discard.textContent = 'Discard queued prompt'
        discard.addEventListener('click', async () => {
          const result = await queueRequest('discard', { submissionId: entry.submissionId })
          if (result?.ok) { row.remove(); flushQueue() }
          else notify('alert', 'Could not discard queued prompt')
        })
        row.appendChild(discard); body.appendChild(row)
      }
    }).catch(() => {})
  }
  pill.querySelector('.status').addEventListener('click', (e) => {
    e.stopPropagation()
    if (statusMenu.classList.contains('on')) { statusMenu.classList.remove('on'); return }
    hideQueue(); whoMenu.classList.remove('on') // only one popover open at a time
    renderStatusMenu()
    anchorPopover(statusMenu, pill.querySelector('.status'), 300) // 300 = .status-menu width in styles.js
    statusMenu.classList.add('on')
  })

  // ---------- bridge connection (status dot + live nudges) ----------
  let wsOk = false
  let agentLive = false
  let agentLabel = null // which session owns the wake channel (bridge arbiter)
  let agentWake = null // 'push' = owner auto-wakes · 'pull' = surfaces on next prompt
  let agents = [] // full roster incl. standby sessions (toolbar dropdown) // a watcher heartbeats the bridge -> prompts get acted on NOW
  let bridgeCapabilities = {}
  // ---------- queue popover (badge click) ----------
  const Q_CLOCK = '<span class="q-dot q-wait"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><g class="q-hand"><path d="M12 6v6l4 2"/></g></svg></span>'
  const ageOf = (iso) => {
    const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000))
    return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
  }
  // The number the user reads and says: the bridge's bounded LABEL (wraps at 999,
  // see store.mjs), not the ever-growing id. Both are shown wherever there is
  // room — the id is what commits and inbox files cite. Fallback keeps an older
  // bridge's payload (no `label`) rendering something sane instead of blank.
  const numOf = (p) => (p.label ?? p.id.replace(/^(?:pin|nudge)_/, ''))
  // speaking label for text-less prompts: WHAT is marked, not just "a mark"
  function markLabel(p) {
    if (p.units?.length) return (p.intent ? p.intent.label + ': ' : '') + p.units.map(u => u.label).join(' · ').slice(0, 90)
    if (p.targets?.length) return `Mark: ${p.targets.length} elements`
    const t = (p.target?.innerText || '').trim()
    if (t) return `Mark: “${t.length > 48 ? t.slice(0, 48) + '…' : t}”`
    return p.target?.selector ? `Mark: ${p.target.selector}` : 'Mark without element'
  }
  const Q_CHECK = '<span class="q-dot q-done"><svg viewBox="0 0 24 24" class="q-ok"><path d="M20 6 9 17l-5-5"/></svg></span>'
  const qExpanded = new Set() // accordion: which rows show their full text
  const qAmendDraft = new Map() // id -> in-progress follow-up text, survives WS re-renders
  const qAccordion = (row, id) => {
    const detail = document.createElement('div')
    detail.className = 'q-detail'
    const text = document.createElement('div')
    text.className = 'q-detail-text'
    text.textContent = row.querySelector('.q-text').textContent
    detail.appendChild(text)
    row.insertBefore(detail, row.querySelector('.q-amend-list, .q-amend'))
    row.classList.toggle('open', qExpanded.has(id))
    row.addEventListener('click', () => {
      qExpanded.has(id) ? qExpanded.delete(id) : qExpanded.add(id)
      row.classList.toggle('open', qExpanded.has(id))
      saveSnap()
    })
  }
  function renderQueue() {
    const open = pagePins
    const head = queue.querySelector('.q-head')
    const sh = agentLive && agentLabel ? splitLabel(agentLabel) : null // the whole History is one host → its localhost as a single header pill
    const base = open.length ? `${open.length} open nudge${open.length === 1 ? '' : 's'} on this page` : 'No open nudges on this page'
    head.innerHTML = '<span class="q-head-text"></span><span class="q-head-host"></span>'
    head.querySelector('.q-head-text').textContent = sh ? `${base} · ${sh.name}` : base
    const hh = head.querySelector('.q-head-host')
    if (sh?.port) hh.textContent = `localhost:${sh.port}`; else hh.remove()
    const list = queue.querySelector('.q-list')
    list.innerHTML = ''
    for (const p of open) {
      const row = document.createElement('div')
      row.className = 'q-row' + (wsOk && agentLive ? ' live' : '')
      row.innerHTML = `${Q_CLOCK}<span class="q-num"></span><span class="q-id"></span><span class="q-text"></span><span class="q-amc"></span><span class="q-who"></span><span class="q-age"></span><button class="q-add" title="Amend nudge">+</button><button class="q-x" title="Dismiss nudge">×</button>`
      // BOTH numbers, and this is the only surface that shows them side by side:
      // #47 is the pill on the element (how the user finds this row and what they
      // say), nudge_1046 the identity behind it (files, commits). Seeing them
      // together here is what keeps the two from ever reading as a contradiction.
      row.querySelector('.q-num').textContent = `#${numOf(p)}`
      row.querySelector('.q-id').textContent = p.id
      row.querySelector('.q-text').textContent = p.text || markLabel(p)
      const amc = row.querySelector('.q-amc') // "+N" badge when this nudge carries follow-ups
      if (p.amendments?.length) amc.textContent = `+${p.amendments.length}`; else amc.remove()
      row.querySelector('.q-who').textContent = p.owner ? splitLabel(p.owner.label).name : '' // which session owns this nudge (stamped at arrival, immutable); host is implied by the route
      row.querySelector('.q-age').textContent = ageOf(p.createdAt)
      // existing follow-ups — a READABLE block under the row (shows when the row
      // is expanded or being amended), so the user can re-read what they appended
      if (p.amendments?.length) {
        const amlist = document.createElement('div')
        amlist.className = 'q-amend-list'
        for (const a of p.amendments) { const d = document.createElement('div'); d.className = 'q-amend-item'; d.textContent = a.text; amlist.appendChild(d) }
        row.appendChild(amlist)
      }
      // input (with a send button) to append one more (append-only) — only while amending
      const panel = document.createElement('div')
      panel.className = 'q-amend'
      panel.innerHTML = `<div class="q-amend-row"><textarea class="q-amend-input" rows="1" placeholder="Amend ${p.id}… (↩ send · ⇧↩ newline)"></textarea><button class="q-amend-send" title="Send amendment (↩)"><svg viewBox="0 0 24 24">${FEED_ICONS.send}</svg></button></div>`
      row.appendChild(panel)
      panel.addEventListener('click', (e) => e.stopPropagation()) // typing must not toggle the accordion
      const input = panel.querySelector('.q-amend-input')
      input.addEventListener('input', () => { qAmendDraft.set(p.id, input.value); saveSnap() })
      const closeAmend = () => { qAmendDraft.delete(p.id); input.value = ''; row.classList.remove('amending'); saveSnap() }
      let amSending = false
      const submitAmend = async () => {
        const text = input.value.trim()
        if (!text || amSending) return
        amSending = true
        // Clear the draft + close BEFORE the network round-trip. The bridge's WS
        // 'amended' push can re-render this row while the fetch is still in flight;
        // if the draft were still present the fresh row would restore the field
        // WITH the just-sent text (bit us 2026-07-07: "it's still in there"). On
        // failure we put the text back.
        closeAmend()
        let ok = false
        try {
          const r = await fetch(`${HTTP}/comments/${p.id}/amend`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, author }) })
          if (r.ok) { notify('check', `${p.id} amended`); ok = true }
          else if (r.status === 409) { notify('alert', `${p.id} already done`); ok = true } // resolved: don't reopen, the amend is moot
          else notify('alert', `${p.id} not amended`)
        } catch { notify('alert', 'Bridge offline — not amended') }
        if (!ok) { qAmendDraft.set(p.id, text); input.value = text; row.classList.add('amending', 'open'); input.focus() } // give the text back
        amSending = false
      }
      panel.querySelector('.q-amend-send').addEventListener('click', (e) => { e.stopPropagation(); submitAmend() })
      const amendmentKeyDown = (e) => {
        e.stopPropagation()
        if (e.key === 'Escape') { closeAmend(); return }
        // Enter (or ⌘/Ctrl+Enter) sends; Shift+Enter inserts a newline
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitAmend() }
      }
      inputKeyHandlers.set(input, amendmentKeyDown)
      input.addEventListener('keydown', amendmentKeyDown)
      qAccordion(row, p.id)
      row.querySelector('.q-add').addEventListener('click', (e) => {
        e.stopPropagation()
        const on = row.classList.toggle('amending')
        if (on) { qExpanded.add(p.id); row.classList.add('open'); input.focus() } else closeAmend()
      })
      // restore an in-progress draft across WS re-renders (don't lose a half-typed thought)
      if (qAmendDraft.has(p.id)) { row.classList.add('amending', 'open'); input.value = qAmendDraft.get(p.id); requestAnimationFrame(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length) }) }
      row.querySelector('.q-x').addEventListener('click', async (e) => {
        e.stopPropagation()
        try {
          const r = await fetch(`${HTTP}/comments/${p.id}`, { method: 'DELETE' })
          if (!r.ok) return notify('alert', `${p.id} not found`)
          // The row vanishes either way (WS refresh) — but WHO was told is the
          // part the user actually needs: a nudge is at its agent in milliseconds,
          // so this is normally a withdrawal of running work, not a tidy-up. Say
          // what really happened instead of a hopeful "dismissed" (2026-07-29).
          const { notified, agent, wake } = await r.json().catch(() => ({}))
          if (!notified) notify('check', `#${numOf(p)} discarded — no live recipient confirmed`)
          else if (wake === 'pull') notify('check', `#${numOf(p)} withdrawn — ${agent} learns on its next prompt`)
          else notify('check', `#${numOf(p)} withdrawn — ${agent} notified`)
        } catch { notify('alert', 'Bridge offline — not dismissed') }
      })
      list.appendChild(row)
    }
    // history: this route's resolved nudges, newest first — completion feedback
    // lives HERE (the page dot disappears on resolve, by design)
    if (pageDone.length) {
      const div = document.createElement('div')
      div.className = 'q-div'
      div.textContent = 'Done'
      list.appendChild(div)
      for (const p of pageDone) {
        const row = document.createElement('div')
        row.className = 'q-row done'
        row.innerHTML = `${Q_CHECK}<span class="q-num"></span><span class="q-id"></span><span class="q-text"></span><span class="q-who"></span><span class="q-age"></span>`
        row.querySelector('.q-num').textContent = `#${numOf(p)}`
        row.querySelector('.q-id').textContent = p.id
        row.querySelector('.q-text').textContent = p.text || markLabel(p)
        row.querySelector('.q-who').textContent = p.owner ? splitLabel(p.owner.label).name : ''
        row.querySelector('.q-age').textContent = ageOf(p.resolvedAt || p.createdAt)
        qAccordion(row, p.id)
        list.appendChild(row)
      }
    }
  }

  // ---------- open-nudge pills (subtle DOM presence of the queue) ----------
  // Each open nudge shows its NUMBER at the marked element — the number is the
  // referent for chat ("Nudge 123 does that"), so it must be readable, not a dot.
  const dotTargets = (p) => (p.targets?.length ? p.targets.map(t => t.selector) : [p.target?.selector]).filter(Boolean)
  function renderDots() {
    dots.innerHTML = ''
    for (const p of pagePins) {
      for (const sel of dotTargets(p)) {
        const d = document.createElement('div')
        d.className = 'dot' + (wsOk && agentLive ? ' live' : '')
        // same badge language as the queue rows: ring + Lucide clock, the hand
        // sweeps while an agent is live (a plain green dot read like a stuck
        // status LED — a running clock reads as work, 2026-07-05)
        d.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><g class="d-hand"><path d="M12 6v6l4 2"/></g></svg><span class="d-num"></span>'
        d.querySelector('.d-num').textContent = numOf(p)
        d.title = `#${numOf(p)} · ${p.id} · ${p.text || markLabel(p)}`
        d.__sel = sel
        d.addEventListener('click', (e) => { e.stopPropagation(); showQueue() })
        dots.appendChild(d)
      }
    }
    positionDots()
  }
  function positionDots() {
    for (const d of dots.children) {
      let r = null
      try { const n = document.querySelector(d.__sel); if (n) r = n.getBoundingClientRect() } catch { /* bad selector */ }
      if (!r || (r.width < 2 && r.height < 2) || r.bottom < 0 || r.top > window.innerHeight) { d.style.display = 'none'; continue }
      d.style.display = 'flex' // inline display must not kill the badge's flex centring
      // pill width varies with the number — measure after display is set
      d.style.left = Math.min(window.innerWidth - d.offsetWidth - 4, r.right - 10) + 'px'
      d.style.top = Math.max(2, r.top - 9) + 'px'
    }
  }
  let dotRaf = 0
  const scheduleDots = () => { if (!dotRaf) dotRaf = requestAnimationFrame(() => { dotRaf = 0; positionDots() }) }
  addEventListener('scroll', scheduleDots, { capture: true, passive: true })
  addEventListener('resize', scheduleDots, { passive: true })
  setInterval(() => { if (dots.children.length) positionDots() }, 1500) // SPA re-renders move anchors without scroll
  function showQueue() {
    whoMenu.classList.remove('on'); statusMenu.classList.remove('on') // only one popover open at a time
    renderQueue()
    anchorPopover(queue, pill.querySelector('.count'), 420) // 420 = .queue width in styles.js
    queue.classList.add('on')
    saveSnap()
  }
  function hideQueue() { queue.classList.remove('on'); saveSnap() }
  const onDocPointerDown = (e) => {
    const path = e.composedPath()
    // status hint closes on any outside click (independent of the other popovers)
    if (statusMenu.classList.contains('on') && !path.includes(statusMenu) && !path.includes(pill.querySelector('.status'))) statusMenu.classList.remove('on')
    if (!queue.classList.contains('on')) return
    if (!path.includes(queue) && !path.includes(pill.querySelector('.count'))) hideQueue()
    if (whoMenu.classList.contains('on') && !path.includes(whoMenu) && !path.includes(pill.querySelector('.who'))) whoMenu.classList.remove('on')
  }
  window.addEventListener('pointerdown', onDocPointerDown, true)

  function updatePill() {
    emitStatus()
    const dot = pill.querySelector('.status')
    // A pull owner IS live (heartbeating) but does NOT auto-start on a new
    // nudge — the icon stays green (honest: an agent owns this host), the TEXT
    // tells the truth about whether it comes automatically.
    const pull = agentLive && agentWake === 'pull'
    dot.classList.toggle('ok', wsOk && agentLive)
    dot.classList.toggle('half', wsOk && !agentLive)
    dot.title = !wsOk ? 'Bridge unreachable'
      : !agentLive ? 'Bridge up — no agent (nudges are stored)'
      : pull ? `Received — ${agentLabel ? splitLabel(agentLabel).name : '?'} (pull): arrives with the next message`
      : `Agent live — ${agentLabel ? splitLabel(agentLabel).name : '?'} (wakes automatically)`
    // session label + this tab's localhost IN the toolbar (the user must always know
    // which agent reacts AND which localhost this is)
    const who = pill.querySelector('.who')
    const showWho = wsOk && (agentLive && !!agentLabel || agents.length > 0)
    const owner = agentLive && agentLabel ? splitLabel(agentLabel) : null
    // "Agent:" in the Pick/Freeform typeface names what the line behind it IS
    who.querySelector('.who-kind').textContent = owner ? 'Agent:' : ''
    who.querySelector('.who-label').textContent = owner ? owner.name : (agents.length ? `${agents.length} sessions` : '')
    // the owner's session id8, visible WITHOUT any click — the un-collidable key
    // the arm report prints, so the user matches chat ↔ toolbar at a glance
    const ownerAgent = agents.find(a => a.owner)
    who.querySelector('.who-id').textContent = owner && ownerAgent?.session ? ownerAgent.session.slice(0, 8) : ''
    // honest wake mode right in the toolbar: "Pull" (amber, needs your action)
    // for a pull owner, nothing for an auto-waking owner — green must not imply
    // "comes automatically" when it does not
    const wakeTag = who.querySelector('.who-wake')
    wakeTag.textContent = pull ? 'Pull' : ''
    wakeTag.title = pull ? 'Nudge is stored and reaches the agent session with your next message' : ''
    wakeTag.style.display = pull ? 'inline-block' : 'none'
    // the localhost as a clean pill (from the label's :PORT suffix), never inline in the name
    who.querySelector('.who-host').textContent = owner?.port ? `localhost:${owner.port}` : ''
    who.title = showWho ? 'Switch session — pick which agent gets your nudges' : ''
    who.style.display = showWho ? 'inline-flex' : 'none'
    pill.querySelector('.who-sep').style.display = showWho ? 'inline-block' : 'none'
    const openCount = pagePins.filter(p => p.status === 'open').length
    const count = pill.querySelector('.count')
    count.textContent = String(openCount)
    count.classList.toggle('show', openCount > 0)
    count.title = `${openCount} open — click for list + history`
    if (openCount === 0) hideQueue()
    else if (queue.classList.contains('on')) renderQueue() // live refresh while open
    // mirror ALL states into the toolbar icon: grey (overlay off) / red (no
    // bridge) / amber (bridge, no agent listening) / green (agent live)
    try { chrome.runtime.sendMessage({ type: 'nudge-state', active: mode !== 'off', bridgeOk: wsOk, agentLive, open: openCount }) } catch { /* extension reloading */ }
  }
  let sock, retryTimer, retryDelay = 3000, hadOutage = false, lastHelloUrl = null
  // A handshake that never completes keeps the socket CONNECTING, and connect()
  // refuses to open a second one meanwhile: without a bound the tab stayed
  // offline until the browser gave up on its own (2026-12-13).
  const HANDSHAKE_MS = 5000
  let handshakeTimer = null
  let endpointReady = false
  let dead = false // set by the orphan cleanup: NOTHING may reconnect afterwards
  function connect() {
    if (dead || !endpointReady || (sock && [0, 1].includes(sock.readyState))) return
    clearTimeout(retryTimer)
    let current
    try { current = new WebSocket(WS); sock = current } catch { return scheduleRetry() }
    clearTimeout(handshakeTimer)
    handshakeTimer = setTimeout(() => {
      if (dead || sock !== current || current.readyState !== 0) return
      try { current.close() } catch { /* already failing */ } // onclose schedules the retry
    }, HANDSHAKE_MS)
    current.onopen = () => {
      if (sock === current) clearTimeout(handshakeTimer)
      if (dead || sock !== current) return
      try { current.send(JSON.stringify({ type: 'hello', url: location.href, browserSource })); lastHelloUrl = location.href } catch { /* racing close */ }
      if (hadOutage) { notify('check', 'Bridge reconnected'); hadOutage = false }
      wsOk = true; retryDelay = 3000; updatePill(); flushQueue()
    }
    current.onmessage = (e) => {
      if (dead || sock !== current) return
      try {
        const msg = JSON.parse(e.data)
        if (msg.type === 'pins') {
          bridgeCapabilities = msg.capabilities || {}
          agentLive = !!msg.agentLive
          if (agentLive && msg.agentLabel && msg.agentLabel !== agentLabel) { const s = splitLabel(msg.agentLabel); notify('check', `Agent: ${s.name}`, s.port ? `localhost:${s.port}` : '') }
          agentLabel = agentLive ? msg.agentLabel || null : null
          agentWake = agentLive ? (msg.agentWake || null) : null
          agents = msg.agents || []
          if (whoMenu.classList.contains('on')) renderWhoMenu() // live refresh
          if (statusMenu.classList.contains('on')) renderStatusMenu() // live refresh: arm/disarm reflects at once
          acceptPins(msg.pins)
        }
        if (msg.type === 'capture-after' && !msg.pin?.browserSource) captureAfter(msg.pin)
        if (msg.type === 'capture-after-v2' && bridgeCapabilities.sourceBoundEvidence === 1)
          captureAfter(allPins.find(p => p.id === msg.id), msg.requestId)
        if (msg.type === 'reload' && NUDGE_PLATFORM.developmentReload) chrome.runtime.sendMessage({ type: 'nudge-dev-reload' })
      } catch { /* ignore malformed frames */ }
    }
    current.onclose = () => {
      if (sock === current) clearTimeout(handshakeTimer)
      if (dead || sock !== current) return
      if (wsOk && !hadOutage) { notify('alert', 'Bridge disconnected'); hadOutage = true }
      wsOk = false; agentLive = false; updatePill(); scheduleRetry()
      if (statusMenu.classList.contains('on')) renderStatusMenu()
      // ask the SW to (re)start the bridge via the native host — Chrome heals itself
      try { chrome.runtime.sendMessage({ type: 'nudge-bridge-down' }) } catch { /* orphan */ }
    }
    current.onerror = () => { if (dead || sock !== current) return; try { current.close() } catch { /* already closed */ } }
  }
  // exponential backoff, capped LOW (browser-tools-mcp reconnects at a fixed 5s —
  // a tab must not be blind for half a minute after a bridge restart), plus an
  // immediate retry when the user returns to the tab
  function scheduleRetry() {
    if (dead) return
    clearTimeout(retryTimer)
    retryTimer = setTimeout(connect, retryDelay)
    retryDelay = Math.min(8000, retryDelay * 1.5)
  }
  const onVisibility = () => {
    if (dead || !endpointReady || document.hidden) return
    if (!wsOk) { retryDelay = 3000; connect() }
    else {
      flushQueue()
      try { sock.send(JSON.stringify({ type: 'hello', url: location.href, browserSource })); lastHelloUrl = location.href } catch { /* connection changed */ }
    }
  }
  window.addEventListener('focus', onVisibility)
  document.addEventListener('visibilitychange', onVisibility)

  // ---------- global listeners ----------
  const isEditable = (el) => !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))
  const onWinKeyDown = (e) => {
    if (e.key === 'Escape' && statusMenu.classList.contains('on')) { statusMenu.classList.remove('on'); return }
    if (e.key === 'Escape' && whoMenu.classList.contains('on')) { whoMenu.classList.remove('on'); return }
    if (e.key === 'Escape' && queue.classList.contains('on')) { hideQueue(); return }
    if (e.key === 'Escape' && mode !== 'off') { setMode('idle'); return }
    // single-key tool switch (Figma/Cursor-design-mode convention), tightly
    // gated so it never fights the page: only when the overlay is active but not
    // composing, no modifier, focus not in any editable field, no popover open.
    if (mode === 'off' || mode === 'composing') return
    if (e.metaKey || e.ctrlKey || e.altKey) return
    // Window capture sees the shadow host as target/activeElement. Inspect the
    // composed path as well, including the textarea while Shift-collecting.
    if (e.composedPath().some(isEditable) || isEditable(document.activeElement) || isEditable(root.activeElement)) return
    if (whoMenu.classList.contains('on') || queue.classList.contains('on') || statusMenu.classList.contains('on')) return
    const k = e.key.toLowerCase()
    if ((k === 'p' || k === 'f') && tucked()) {
      if (offSync()) return // switched off: no key brings the tools back, only the icon or its shortcut
      showOnQuiet(true)
    }
    if (k === 'p') { e.preventDefault(); e.stopPropagation(); setMode(mode === 'picking' ? 'idle' : 'picking') }
    else if (k === 'f') { e.preventDefault(); e.stopPropagation(); setMode(mode === 'drawing' ? 'idle' : 'drawing') }
  }
  // Window capture, not document: a page that stops presses inside its own
  // chrome at window capture (the sandbox variant bar shields its rows) would
  // otherwise keep picks there from ever reaching Nudge (2026-11-16).
  window.addEventListener('mousemove', onMove, true)
  window.addEventListener('pointerdown', onClick, true)
  window.addEventListener('click', onClickSuppress, true)
  window.addEventListener('click', onDeclaredSend, true)
  document.addEventListener('groundworks-nudge:status-request', onStatusRequest)
  keepSource()
  // Window capture keeps page shortcuts ahead of document-capture dialogs.
  // Earlier page listeners on window can still consume keys. page-hook.js
  // fences keys from Nudge chrome at document_start, before those listeners;
  // this controller handles its shadow-local UI commands above. Suite O keeps
  // Escape's existing page-dialog contract; input-contract covers early canvas
  // handlers during real typing and submission.
  window.addEventListener('keydown', onWinKeyDown, true)

  // ---------- moat: reaching for the toolbar must not dismiss page state ----------
  // A page modal often uses a full-screen backdrop that hides on any click
  // outside it (roots' own RequestPopover: overlay-click → hide). The Nudge host
  // is full-screen but pointer-events:none, so a click that just MISSES the
  // toolbar falls THROUGH and dismisses the page's modal — reaching for the
  // toolbar shouldn't touch the page (bit us 2026-07-07). Absorb near-miss
  // clicks in a thin moat around visible Nudge chrome. Only idle/composing —
  // picking/drawing genuinely need page clicks — and only the immediate margin,
  // so real page clicks farther away dismiss the modal as the page intends.
  const MOAT = 12
  const nearChrome = (x, y) => {
    const widgets = [pill]
    if (mode === 'composing') widgets.push(composer)
    if (queue.classList.contains('on')) widgets.push(queue)
    if (whoMenu.classList.contains('on')) widgets.push(whoMenu)
    if (statusMenu.classList.contains('on')) widgets.push(statusMenu)
    for (const w of widgets) {
      const r = w.getBoundingClientRect()
      if (r.width && x >= r.left - MOAT && x <= r.right + MOAT && y >= r.top - MOAT && y <= r.bottom + MOAT) return true
    }
    return false
  }
  const swallowMoat = (e) => {
    if (mode === 'off' || mode === 'picking' || mode === 'drawing') return
    // ...and never a Shift+click that extends the selection: the composer opens
    // BESIDE the mark, so the next element the user wants is often exactly in the
    // moat — the second half of "Shift doesn't work reliably" (2026-07-29).
    // Nobody reaches for the toolbar with Shift held, so the moat's premise
    // (an ACCIDENTAL near-miss) simply doesn't apply to this gesture.
    if (e.shiftKey && mode === 'composing' && picked && !picked.stroke) return
    if (inOverlay(e)) return // a real widget hit — its own handlers run
    // caught at WINDOW capture, the first hop: stopping here blocks the page's
    // backdrop-click AND any capture-phase outside-click dismisser downstream
    if (nearChrome(e.clientX, e.clientY)) { e.preventDefault(); e.stopImmediatePropagation() }
  }
  const MOAT_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']
  for (const t of MOAT_EVENTS) window.addEventListener(t, swallowMoat, true)

  // Page menus/dropdowns often detect outside-clicks with a document CAPTURE-phase
  // pointerdown listener (roots' own @roots/ui actionMenu: addEventListener(
  // 'pointerdown', onOutside, true)). A click on Nudge chrome retargets to our
  // host — "outside" their menu — so the menu closes the instant the user reaches
  // for the toolbar (bit us 2026-07-07 on the estimate sort dropdown). The
  // host bubble-stop is too late (capture fires first). Swallow the pointerdown/
  // mousedown of a genuine Nudge-widget hit at WINDOW capture, the first hop, so
  // no page outside-detector — capture or bubble — ever sees it. Our controls act
  // on `click` (a separate event, still fires); the grip needs its own
  // pointerdown for dragging, so leave it through.
  const swallowChromePointer = (e) => {
    if (!inOverlay(e)) return
    // widgets that genuinely need their OWN pointerdown: the grip (drag), the
    // draw layer (lasso), and any text field (caret placement / focus — the
    // composer textarea, the History amend input). Everything else in the chrome
    // acts on `click`, so swallowing its pointerdown blocks the page's
    // outside-detector without any loss.
    const path = e.composedPath()
    // Start header dragging here, before page capture-phase outside-click
    // handlers can dismiss the UI whose element the user is describing.
    if (path.includes(composerGrip)) {
      if (e.type === 'pointerdown') startComposerDrag(e)
      e.stopImmediatePropagation()
      return
    }
    if (path.includes(grip) || path.includes(draw)) return
    const t = path[0]
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable)) return
    e.stopImmediatePropagation()
  }
  const CHROME_POINTER_EVENTS = ['pointerdown', 'mousedown']
  for (const t of CHROME_POINTER_EVENTS) window.addEventListener(t, swallowChromePointer, true)

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.type === 'nudge-document-current' && sender.id === chrome.runtime.id) {
      reply({ document: documentToken, url: location.href })
      return
    }
    if (msg.type === 'nudge-toggle') {
      // on a quiet page the icon shows or hides the toolbar; the bridge stays on
      if (quietPage() && mode !== 'off') {
        showOnQuiet(!shownOnQuiet)
        if (!shownOnQuiet && mode !== 'idle') setMode('idle'); else applyChrome()
        updatePill()
        return
      }
      const off = mode !== 'off'
      persistOff(off) // remember first, then switch — the other tabs follow via onChanged
      setMode(off ? 'off' : 'idle')
    }
    // Chrome drops a tab's icon AND badge on every navigation, including the
    // pure history navigation of an SPA router. The SW asks for them afterwards.
    if (msg.type === 'nudge-state-req') {
      acceptPins(allPins)
      // Icon refreshes at navigation completion can duplicate the earlier URL
      // update. Refresh bridge routing only when the URL really changed.
      if (lastHelloUrl !== location.href) onVisibility()
    }
  })
  // A toggle applies everywhere at once: the tab that was clicked has already
  // switched — all others (and other localhost ports) listen here.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (dead || area !== 'local' || !changes.nudgeOff) return
    const off = !!changes.nudgeOff.newValue
    mirrorOff(off)
    if (off && quietPage()) { showOnQuiet(false); setMode('idle') } // the toolbar goes, the page's own send stays
    else followOff()
  })

  // Orphan self-cleanup: after chrome.runtime.reload() (dev auto-reload), content
  // scripts in tabs that did not refresh keep running with an INVALIDATED extension
  // context — the overlay looks alive but chrome.* calls throw and buttons half-work
  // (bit us 2026-07-04: "Cancel does nothing"). Detect invalidation and remove
  // the whole overlay; the refreshed tab gets a fresh, working script. Crucially,
  // tear down the GLOBAL capture-phase listeners too: a removed host still left
  // onClick/onMove on document, so a dead overlay kept swallowing clicks
  // (preventDefault/stopPropagation) and ran openComposer on a detached composer —
  // pinning silently died with NO popover until a manual refresh (bit us
  // 2026-07-05 during the port: "the popover doesn't appear").
  // Additionally (bit us 2026-07-05 after the Nudge rename): closing the
  // socket fires onclose -> scheduleRetry -> the reconnect loop SURVIVED the
  // cleanup and spammed "WebSocket connection failed" forever; the
  // visibilitychange flush threw on the dead context too. `dead` gates all of
  // it, and the handlers are detached before the socket is closed.
  const orphanCheck = setInterval(() => {
    try { chrome.runtime.getURL('') } catch {
      clearInterval(orphanCheck)
      dead = true
      cancelAnimationFrame(anchorFrame)
      removeEventListener('scroll', scheduleAnchor, true)
      removeEventListener('resize', scheduleAnchor)
      cancelPillDrag()
      endComposerDrag()
      composerObserver.disconnect()
      popoverObserver.disconnect()
      for (const observer of popoverResizeObservers) observer.disconnect()
      for (const timer of afterRetryTimers.values()) clearTimeout(timer)
      latestAfterRequests.clear()
      window.removeEventListener('focus', onVisibility)
      clearTimeout(retryTimer)
      clearTimeout(handshakeTimer)
      try { if (sock) { sock.onclose = null; sock.onerror = null; sock.close() } } catch { /* already dead */ }
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('mousemove', onMove, true)
      window.removeEventListener('pointerdown', onClick, true)
      window.removeEventListener('click', onClickSuppress, true)
      window.removeEventListener('click', onDeclaredSend, true)
      document.removeEventListener('groundworks-nudge:status-request', onStatusRequest)
      clearTimeout(sourceTimer)
      chromeWatch.disconnect()
      document.documentElement.removeAttribute('data-nudge-send-ready')
      window.removeEventListener('keydown', onWinKeyDown, true)
      window.removeEventListener('pointerdown', onDocPointerDown, true)
      for (const t of MOAT_EVENTS) window.removeEventListener(t, swallowMoat, true)
      for (const t of CHROME_POINTER_EVENTS) window.removeEventListener(t, swallowChromePointer, true)
      host.remove()
      showReloadHint() // don't vanish silently — tell the user the one keystroke that heals the tab
    }
  }, 5000)

  // The overlay used to disappear WITHOUT A WORD when the extension reloaded
  // (dev auto-reload, update): the tab looked like "Nudge broken" until a manual
  // page reload (bit us 2026-07-08). Plain-DOM banner — no chrome.* (the
  // context is dead), no shadow styles (the host is gone): one pill in the brand
  // midnight, dismiss on click, gone with the reload it asks for.
  function showReloadHint() {
    if (document.getElementById('__groundworks-nudge-reload-hint')) return
    const n = document.createElement('div')
    n.id = '__groundworks-nudge-reload-hint'
    n.textContent = 'Nudge updated — press ⌘R to reload the toolbar'
    n.title = 'Click to dismiss'
    n.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;background:#1A1F26;color:#F2EFEA;font:500 12px/1.4 -apple-system,"Helvetica Neue",sans-serif;letter-spacing:.01em;padding:8px 14px;border-radius:999px;border:1px solid #3A4250;box-shadow:0 1px 2px rgba(0,0,0,.3),0 4px 12px rgba(14,19,24,.35);cursor:pointer;'
    n.addEventListener('click', () => n.remove())
    document.documentElement.appendChild(n)
  }

  // ---------- reload resilience: the working state survives the page reload ----------
  // The agent edits code WHILE the user is mid-thought — the dev server reloads the
  // tab and the content script dies with the half-written nudge inside it
  // (2026-07-29: "I'm losing what I was about to do"). Nothing in the DOM
  // survives a navigation, so the WORKING state is snapshotted into sessionStorage
  // (per TAB and per origin: it dies with the tab, and two tabs on the same route
  // never restore each other's draft) and rebuilt on the next load.
  // What CANNOT be rebuilt is the live DOM node behind a mark — the app may
  // simply not render it again. So every mark carries its context FROZEN at pick
  // time (selector, xpath, innerText, outerHTML, styles) and the send path uses
  // that copy when the element is gone. Worst case the ANCHOR is lost and the
  // composer says so; the typed text never is.
  const SNAP_KEY = '__rootsNudgeSession'
  const SNAP_TTL = 6 * 3600e3 // sessionStorage also survives "reopen closed tab" — never restore an ancient draft
  const RELOCATE_MS = 6000 // how long to keep looking for the element after a reload
  let queueWanted = false // the History popover was open when the reload hit
  let relocating = false // searching for the marked element right now
  let pinCache = [] // last nudge list WITHOUT screenshots (those are megabytes)
  let snapTimer = 0

  function saveSnap() { clearTimeout(snapTimer); snapTimer = setTimeout(saveSnapNow, 200) }
  function saveSnapNow() {
    clearTimeout(snapTimer)
    if (dead) return // orphaned script — the fresh one owns the snapshot
    // the frozen context is the pick-time copy: cheap to write on every keystroke,
    // and the right thing to restore (it is what the mark was made of)
    const c = picked && composer.style.display === 'block' ? {
      text: ta.value,
      sel: [ta.selectionStart, ta.selectionEnd],
      focused: root.activeElement === ta,
      rect: picked.rect,
      position: picked.composerPosition || null,
      ctx: picked.frozen || contextOf(picked),
      stroke: picked.stroke || null,
      regionAnchor: picked.stroke ? picked.regionAnchor : null,
      multi: multi.map(m => ({ ctx: m.frozen || contextOf(m), rect: m.part ? m.rect : undefined })),
      retryRef: pendingSubmission?.target === picked && pendingSubmission.durable && pendingSubmission.payload.text === ta.value.trim()
        ? pendingSubmission.ref : pendingRestore?.target === picked ? pendingRestore.ref : null,
    } : null
    try {
      sessionStorage.setItem(SNAP_KEY, JSON.stringify({
        at: Date.now(), url: location.href, mode, composer: c,
        // the INTENT, never the clamped spot: a narrow viewport (DevTools open
        // while the tab reloads) must not turn into the remembered position
        pill: pillWant,
        queue: { open: queue.classList.contains('on'), expanded: [...qExpanded], amend: [...qAmendDraft] },
        pins: pinCache, agent: { live: agentLive, label: agentLabel, wake: agentWake, list: agents },
      }))
      return true
    } catch { return false } // caller must not send without durable retry state
  }
  addEventListener('pagehide', saveSnapNow) // the last word before the tab goes

  function snapRead() {
    try {
      const s = JSON.parse(sessionStorage.getItem(SNAP_KEY) || 'null')
      return s && typeof s === 'object' && Date.now() - s.at < SNAP_TTL ? s : null
    } catch { return null } // storage blocked, or a payload from an older version
  }

  // finding the element again: selector first — it is what the pick committed to
  // and what every other locator path in this script trusts (dots, after-shot,
  // send) — then the structural xpath, which survives class churn.
  // The xpath is POSITIONAL, though: with the marked element gone, /div[1] simply
  // resolves to whatever moved up into its place. Suite Q4 caught exactly that
  // (a mark on #alpha silently re-anchored onto #beta). A stranger under the
  // composer's tip is worse than an honest "element gone" — the frozen context is
  // still correct and still sends — so the xpath hit must prove its identity:
  // same tag, same id, and (idless) the same visible text.
  const tagOfCtx = (ctx) => (/^<([a-z0-9-]+)/i.exec(ctx?.outerHTML || '') || [])[1]?.toLowerCase()
  const idOfCtx = (ctx) => (/\bid="([^"]*)"/.exec(ctx?.outerHTML || '') || [])[1] || ''
  function sameish(n, ctx) {
    const tag = tagOfCtx(ctx)
    if (tag && n.tagName.toLowerCase() !== tag) return false
    const id = idOfCtx(ctx)
    if (id || n.id) return id === n.id // an id is an identity claim on both sides
    if (ctx.part) return true // the frozen text is the part's, not its host's
    const was = (ctx.innerText || '').trim()
    return !was || was.slice(0, 60) === textOf(n).slice(0, 60)
  }
  function findNode(ctx) {
    if (!ctx) return null
    const ok = (n) => n?.nodeType === 1 && n !== host && !host.contains(n)
    try { const n = document.querySelector(ctx.selector); if (ok(n)) return n } catch { /* selector no longer parses */ }
    if (!ctx.xpath) return null
    try {
      const n = document.evaluate(ctx.xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue
      if (ok(n) && sameish(n, ctx)) return n
    } catch { /* malformed xpath */ }
    return null
  }
  function attachPicked(n) {
    picked.el = n
    // the node may have come back via the xpath — then the stored selector is
    // stale and the nudge must ship one that is true for THIS render
    let stillTrue = false
    try { stillTrue = document.querySelector(picked.selector) === n } catch { /* invalid selector */ }
    if (!stillTrue) picked.selector = cssPath(n)
    picked.source = sourceHint(n) || picked.source
    if (!picked.stroke) picked.rect = markRect(picked)
    else { followRegion(); placeComposer(picked.rect) }
    picked.frozen = withPart(elementContext(n, picked.selector, picked.source), picked.part) // refreeze for the NEXT reload
    if (!picked.stroke) {
      picked.chainPart = picked.part
      const chain = [n]
      let cur = n.parentElement
      while (cur && cur !== document.body && chain.length < 5) { chain.push(cur); cur = cur.parentElement }
      picked.chain = chain
      highlight(picked.rect)
      if (multi.length < 2) renderLayerChips()
      placeComposer(picked.rect) // the mark may sit elsewhere now — the tip must point at it again
    }
    renderMeta()
    saveSnap()
  }
  function attachMulti(m, n) {
    m.el = n
    try { if (document.querySelector(m.selector) !== n) m.selector = cssPath(n) } catch { m.selector = cssPath(n) }
    m.frozen = withPart(elementContext(n, m.selector, m.source), m.part)
    if (!m.outline) m.outline = multiOutlineFor(n)
    repositionMulti()
    if (multi.length > 1) multiMeta()
  }
  // The app re-renders LATER than this script runs (frameworks hydrate after
  // document_end), so one lookup would almost always miss. Keep looking and snap
  // onto the element the moment it is back.
  function relocate() {
    const pending = () => (picked && !picked.el ? 1 : 0) + multi.filter(m => !m.el).length
    if (!pending()) { relocating = false; return }
    relocating = true
    const t0 = Date.now()
    const tick = () => {
      if (dead || mode === 'off' || !picked) { relocating = false; return }
      if (!picked.el) { const n = findNode(picked.frozen); if (n) attachPicked(n) }
      for (const m of multi) if (!m.el) { const n = findNode(m.frozen); if (n) attachMulti(m, n) }
      const left = pending()
      if (!left || Date.now() - t0 > RELOCATE_MS) {
        relocating = false
        renderMeta()
        // honest, once: the mark keeps its context, it just lost its anchor
        if (left) notify('alert', picked.el ? 'One element is gone after the reload' : 'Element gone after the reload — context kept')
        return
      }
      setTimeout(tick, 150)
    }
    tick()
  }
  function redrawStroke(pts) {
    strokePts = pts.map(([x, y]) => [x, y])
    strokePath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    strokePath.setAttribute('d', 'M' + strokePts.map(p => p.join(' ')).join(' L ') + ' Z')
    draw.innerHTML = ''
    draw.appendChild(strokePath)
  }
  function restoreComposer(c) {
    picked = { el: null, rect: c.rect, selector: c.ctx?.selector, source: c.ctx?.source, part: c.ctx?.part || null, frozen: c.ctx, stroke: c.stroke || null, regionAnchor: c.regionAnchor || null, generation: crypto.randomUUID().replaceAll('-', '') }
    if (Number.isFinite(c.position?.x) && Number.isFinite(c.position?.y))
      picked.composerPosition = { x: c.position.x, y: c.position.y }
    multi = (c.multi || []).map(m => ({ el: null, part: m.ctx?.part || null, rect: m.rect || null, selector: m.ctx?.selector, source: m.ctx?.source, frozen: m.ctx, outline: null }))
    if (multi.length) trackMulti()
    mode = 'composing'
    document.documentElement.style.cursor = ''
    layersRow.style.display = 'none' // no live element yet -> no ancestor chain to offer
    relocating = true // the search starts below; the meta line says so meanwhile
    renderMeta()
    placeComposer(picked.rect)
    if (c.stroke) redrawStroke(c.stroke)
    ta.value = c.text || ''
    if (/^[A-Za-z0-9_-]{8,128}$/.test(c.retryRef || '')) {
      const target = picked
      pendingRestore = { target, ref: c.retryRef, text: (c.text || '').trim() }
    }
    autoGrow()
    // only steal the focus back if the composer HAD it — otherwise the page's own
    // autofocus (search fields, editors) wins, exactly as without Nudge
    if (c.focused) {
      ta.focus()
      try { ta.setSelectionRange(c.sel?.[0] ?? ta.value.length, c.sel?.[1] ?? ta.value.length) } catch { /* text got shorter */ }
    }
    relocate()
    notify('check', c.text ? 'Draft restored' : 'Mark restored')
  }
  function restoreSession() {
    const snap = snapRead()
    // Off beats everything: a switched-off Nudge restores nothing visible — no
    // toolbar, no draft. Only the remembered position, so the bar sits where the
    // user dragged it when switched back on.
    if (switchedOff()) { if (snap?.pill) placePill(snap.pill.x, snap.pill.y); setMode('off'); return }
    if (!snap) { setMode('idle'); return } // default: overlay visible on localhost
    // 1. the toolbar at its remembered spot in the FIRST paint — the async
    //    chrome.storage read lands on the same coordinates a tick later
    if (snap.pill) placePill(snap.pill.x, snap.pill.y)
    // A mark belongs to the ROUTE it was made on: sessionStorage is per origin,
    // so a plain link click would otherwise carry the draft to a page whose DOM
    // never had that element. Same route test as everywhere else in this script.
    const sameRoute = samePage(snap.url || '')
    // 2. what the History popover was showing, including half-typed follow-ups
    //    (keyed by nudge id — they only surface where that nudge is listed)
    for (const id of snap.queue?.expanded || []) qExpanded.add(id)
    for (const [id, text] of snap.queue?.amend || []) qAmendDraft.set(id, text)
    queueWanted = sameRoute && !!snap.queue?.open
    // 3. the mode the user left the tab in — an overlay they switched off stays off
    setMode(snap.mode === 'composing' || snap.mode === 'off' ? 'idle' : (snap.mode || 'idle'))
    // 4. badge, dots and session label from the last known list. The WS frame
    //    overwrites all of it within a moment; this only kills the flicker.
    if (snap.agent) { agentLive = !!snap.agent.live; agentLabel = snap.agent.label || null; agentWake = snap.agent.wake || null; agents = snap.agent.list || [] }
    if (snap.pins?.length) acceptPins(snap.pins)
    else updatePill()
    // 5. the half-written nudge — the whole point of the exercise
    //    (never against a switched-off overlay: that state carries no composer)
    if (snap.composer && sameRoute && mode !== 'off') {
      restoreComposer(snap.composer)
      if (snap.mode === 'picking') mode = 'picking' // Shift-collecting stayed armed
    }
  }
  // A snapshot from an older version must never cost the user the overlay itself
  try { restoreSession() } catch (e) {
    console.warn('[groundworks-nudge] session restore failed:', e)
    try { sessionStorage.removeItem(SNAP_KEY) } catch { /* storage blocked */ }
    setMode(switchedOff() ? 'off' : 'idle')
  }
  // The synchronous mirror only knows THIS origin — a tab seeing localhost:5276
  // for the first time learns the truth only here, a tick later.
  try {
    chrome.storage.local.get('nudgeOff', ({ nudgeOff }) => {
      if (nudgeOff === undefined || dead) return
      mirrorOff(!!nudgeOff)
      followOff()
    })
  } catch { /* extension reloading */ }

  // resolve the (test-only) port override, THEN open the connection
  const startConnection = () => sourceReady.finally(() => { endpointReady = true; connect() })
  try {
    chrome.storage.local.get('nudgePort')
      .then(({ nudgePort }) => {
        const endpointPort = NUDGE_PLATFORM.bridgePort || nudgePort
        if (endpointPort) { HTTP = `http://localhost:${endpointPort}`; WS = `ws://localhost:${endpointPort}` }
        startConnection()
      })
      .catch(startConnection)
  } catch { startConnection() }
})()
