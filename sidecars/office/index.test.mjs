import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HTML_PATH = join(__dirname, 'index.html');
const HTML_SRC = readFileSync(HTML_PATH, 'utf-8');

function decodeHtmlAttr(val) {
  return String(val)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function createMockElement(id = '') {
  const listeners = new Map();
  const classes = new Set();
  const el = {
    id,
    innerHTML: '',
    textContent: '',
    className: '',
    hidden: false,
    isConnected: true,
    children: [],
    style: {},
    dataset: {},
    attributes: {},
    offsetWidth: 200,
    offsetHeight: 36,
    onclick: null,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c) => classes.has(c),
    },
    appendChild: (node) => { el.children.push(node); return node; },
    setAttribute: (k, v) => { el.attributes[k] = String(v); },
    getAttribute: (k) => (k in el.attributes ? el.attributes[k] : null),
    removeAttribute: (k) => { delete el.attributes[k]; },
    contains: (node) => node === el,
    closest: (selector) => (selector === '[data-tip]' && el.dataset && el.dataset.tip ? el : null),
    getBoundingClientRect: () => ({ left: 10, top: 40, width: 100, height: 20, bottom: 60 }),
    addEventListener: (evt, fn) => {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    dispatchEvent: (evt, payload = {}) => {
      for (const fn of listeners.get(evt) || []) fn(payload);
    },
    querySelectorAll: (selector) => {
      if (selector === '[data-agent-id]') {
        const matches = [];
        const re = /data-agent-id="([^"]*)"/g;
        let m;
        while ((m = re.exec(el.innerHTML)) !== null) {
          const btn = createMockElement();
          btn.dataset.agentId = decodeHtmlAttr(m[1]);
          matches.push(btn);
        }
        el._lastAgentButtons = matches;
        return matches;
      }
      return [];
    },
  };
  return el;
}

function loadWebviewRuntime(options = {}) {
  const {
    storage = {},
    prefersReducedMotion = false,
    throwOnStorage = false,
    language = 'en-US',
  } = options;
  const scriptMatches = [...HTML_SRC.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scriptMatches.length, 1, 'Expected a single inline <script> block in index.html');
  const scriptBody = scriptMatches[0][1];

  const hook = `
      globalThis.__testExports = {
        state,
        escapeHtml,
        safeCssColor,
        stateKindLabel,
        syncToggleGroup,
        syncTablist,
        bindTablistKeyboard,
        syncSelectionAttrs,
        buildPixelWorkstationSVG,
        buildTimelineChartSVG,
        renderHeader,
        renderWorkstationButton,
        renderStudioView,
        renderMapView,
        renderInspector,
        renderFeed,
        renderQuotaGuardCard,
        renderContextView,
        renderAll,
        applyReduceMotion,
        setReduceMotion,
        setLang,
        renderTipIcon,
        renderTipTrigger,
        showTooltip,
        hideTooltip,
        elTooltip,
        announcementState,
        announceStatus,
        pollLiveState,
        loadDemoMode,
        t,
      };
    })();
  `;
  const instrumented = scriptBody.replace(/\}\)\(\);\s*$/, hook);
  assert.notEqual(instrumented, scriptBody, 'Failed to instrument inline script IIFE');

  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, createMockElement(id));
    return elements.get(id);
  };

  const docListeners = new Map();
  const rootAttributes = {};
  const document = {
    documentElement: {
      lang: 'en',
      attributes: rootAttributes,
      setAttribute: (k, v) => { rootAttributes[k] = String(v); },
      getAttribute: (k) => (k in rootAttributes ? rootAttributes[k] : null),
      removeAttribute: (k) => { delete rootAttributes[k]; },
    },
    activeElement: null,
    body: {
      children: [],
      appendChild(node) { this.children.push(node); return node; },
    },
    getElementById: getEl,
    createElement: () => createMockElement(),
    querySelectorAll: () => [],
    addEventListener: (evt, fn) => {
      if (!docListeners.has(evt)) docListeners.set(evt, []);
      docListeners.get(evt).push(fn);
    },
    dispatchEvent: (evt, payload = {}) => {
      for (const fn of docListeners.get(evt) || []) fn(payload);
    },
  };

  const storageMap = new Map(Object.entries(storage));
  const localStorage = {
    getItem: (k) => {
      if (throwOnStorage) throw new Error('Storage disabled');
      return storageMap.has(k) ? storageMap.get(k) : null;
    },
    setItem: (k, v) => {
      if (throwOnStorage) throw new Error('Storage disabled');
      storageMap.set(k, String(v));
    },
  };

  let nextTimerId = 1;
  const pendingTimers = new Map();
  const context = {
    document,
    window: {
      location: { search: '' },
      innerWidth: 800,
      addEventListener: () => {},
      matchMedia: (query) => ({
        matches: query === '(prefers-reduced-motion: reduce)' ? Boolean(prefersReducedMotion) : false,
        media: query,
      }),
    },
    navigator: { language },
    localStorage,
    URLSearchParams,
    setTimeout: (fn) => {
      const id = nextTimerId++;
      pendingTimers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => {
      pendingTimers.delete(id);
    },
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: async () => ({ ok: false }),
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    isNaN,
  };
  context.globalThis = context;

  vm.runInNewContext(instrumented, context);
  const flushTimers = () => {
    const callbacks = [...pendingTimers.values()];
    pendingTimers.clear();
    for (const cb of callbacks) cb();
  };
  return { exports: context.__testExports, elements, document, storageMap, flushTimers, pendingTimers };
}

const CANARY = '<span data-xss-canary="1">x</span>';
const ATTR_BREAKOUT = '"><img src=x onerror=alert(1)>';
const QUOTE_MIX = `a&b<c>d"e'f`;

function buildAdversarialFixture() {
  const orchId = `orch-${ATTR_BREAKOUT}'&1`;
  const childId = `child-${CANARY}"'&2`;
  const idleId = `idle-${CANARY}'&3`;

  const swarmExtras = Array.from({ length: 5 }, (_, i) => ({
    id: `swarm-${i}-"${CANARY}'`,
    name: `Swarm ${i} ${CANARY}`,
    modelBadge: `Model ${CANARY}`,
    role: `Worker ${QUOTE_MIX}`,
    provider: 'antigravity',
    providerLabel: `Antigravity ${CANARY}`,
    category: 'swarm',
    status: 'active',
    stateKind: 'exec',
    humanStatus: `Coding ${CANARY}`,
    humanSummary: `Reading dir/canary${CANARY}.txt`,
    tool: `read_file${CANARY}`,
    target: `dir/canary${CANARY}.txt`,
    thinking: `Thinking ${CANARY}`,
    tokens: 12000 + i * 100,
    elapsedSec: 42,
    shirtColor: i === 0 ? '#ff0000" onload="alert(1)' : '#06b6d4',
    parentId: orchId,
    parentName: `Lead ${CANARY}`,
    propType: 'plant',
    history: [],
  }));

  const agents = [
    {
      id: orchId,
      name: `Argon ${CANARY}`,
      modelBadge: `Gemini 4 ${ATTR_BREAKOUT}`,
      role: `Orchestrator ${CANARY}`,
      provider: 'antigravity',
      providerLabel: `Antigravity ${CANARY}`,
      category: 'orchestrator',
      status: 'active',
      stateKind: 'plan',
      humanStatus: `Planning ${CANARY}`,
      humanSummary: `Reading dir/canary${CANARY}.txt`,
      handoffNote: `Handoff ${ATTR_BREAKOUT}`,
      tool: `read_file${CANARY}`,
      target: `dir/canary${CANARY}.txt`,
      thinking: `Inspecting ${CANARY}`,
      tokens: 64200,
      elapsedSec: 134,
      shirtColor: 'url(javascript:alert(1))',
      parentId: null,
      parentName: null,
      propType: 'board',
      history: [
        {
          time: `14:52:10${CANARY}`,
          summary: `Reading dir/canary${CANARY}.txt`,
          tech: `read_file → dir/canary${ATTR_BREAKOUT}.txt`,
        },
      ],
      contextWindow: {
        used: 178400,
        limit: 1000000,
        percent: 75.5,
        lastInput: 4120,
        lastCacheRead: 173100,
        lastOutput: 1180,
        cacheHitRate: 97.7,
        swapCount: 2,
        lastSwap: {
          from: `model-a${ATTR_BREAKOUT}`,
          to: `model-b${CANARY}`,
          kind: 'model-swap',
          cacheHitRate: 25.0,
          time: `14:49:12${CANARY}`,
        },
        totalTurns: 12,
        timeline: [
          { step: 1, time: '14:40:00', used: 38200 },
          { step: 2, time: '14:45:00', used: 178400 },
        ],
        topSpikes: [
          {
            delta: 29300,
            tool: 'read_file',
            label: `read_file → dir/canary${CANARY}.txt`,
            time: '14:46:40',
          },
        ],
      },
    },
    {
      id: childId,
      name: `Child ${ATTR_BREAKOUT}`,
      modelBadge: `Hydrogen ${CANARY}`,
      role: `Executor ${CANARY}`,
      provider: 'codex',
      providerLabel: 'Codex CLI',
      category: 'cli',
      status: 'active',
      stateKind: 'exec',
      humanStatus: `Running ${CANARY}`,
      humanSummary: `Editing ${ATTR_BREAKOUT}`,
      tool: `edit_file${CANARY}`,
      target: `src/${ATTR_BREAKOUT}.ts`,
      thinking: `Thinking ${CANARY}`,
      tokens: 15000,
      elapsedSec: 20,
      shirtColor: '#10b981',
      parentId: orchId,
      parentName: `Argon ${CANARY}`,
      propType: 'terminal',
      history: [],
    },
    {
      id: idleId,
      name: `Idle ${CANARY}`,
      modelBadge: `Model ${QUOTE_MIX}`,
      role: `Idle ${CANARY}`,
      provider: 'copilot',
      providerLabel: 'Copilot CLI',
      category: 'swarm',
      status: 'idle',
      stateKind: 'idle',
      humanStatus: `Idle ${ATTR_BREAKOUT}`,
      humanSummary: `Waiting ${CANARY}`,
      tool: 'idle',
      target: '',
      thinking: '',
      tokens: 500,
      elapsedSec: 10,
      shirtColor: '#8b5cf6',
      parentId: null,
      parentName: null,
      propType: 'coffee',
      history: [],
    },
    ...swarmExtras,
  ];

  const feed = [
    {
      time: `14:52:27${CANARY}`,
      agentId: orchId,
      agentName: `Argon ${CANARY}`,
      stateKind: 'plan',
      summary: `Reading dir/canary${CANARY}.txt`,
      tech: `read_file → dir/canary${ATTR_BREAKOUT}.txt`,
    },
  ];

  const quotaGuard = {
    installed: true,
    hasStats: true,
    enabled: true,
    observeOnly: false,
    mode: `balanced${ATTR_BREAKOUT}`,
    version: `0.4.0${CANARY}`,
    updatedAt: '2026-12-24T00:00:00Z',
    thresholds: {
      dailyUncachedBudgetTokens: 2000000,
      weeklyUncachedBudgetTokens: 10000000,
      idleColdCacheWarnMinutes: 20,
    },
    searchGuard: { enabled: true, observeOnly: true },
    stats: {
      hookInvocations: 149,
      duplicateReadsBlocked: 4,
      duplicateReadsObserved: 0,
      estSavedReadTokens: 18400,
      estObservedReadTokens: 0,
      duplicateSearchesObserved: 3,
      duplicateSearchesBlocked: 0,
      contextWarnings: 3,
      sessionBudgetWarnings: 2,
      idleColdCacheWarnings: 2,
      swapAlerts: 2,
      loopWarnings: 1,
      loopTerminations: 0,
      loopTerminationsObserved: 0,
    },
  };

  return { orchId, childId, idleId, agents, feed, quotaGuard };
}

function assertNoRawInjection(html, contextLabel) {
  assert.ok(!html.includes(CANARY), `${contextLabel}: raw canary HTML tag must not appear`);
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'), `${contextLabel}: raw img onerror tag must not appear`);
  assert.ok(!html.includes('onload="alert(1)'), `${contextLabel}: raw SVG attribute breakout must not appear`);
  assert.ok(!html.includes('javascript:alert(1)'), `${contextLabel}: javascript: URI must not appear`);
}

test('index.html includes restrictive CSP meta tag and removes local escAttr', () => {
  assert.match(HTML_SRC, /<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*default-src 'self'[^"]*object-src 'none'[^"]*base-uri 'none'[^"]*"/i);
  assert.ok(!HTML_SRC.includes('escAttr'), 'Incomplete local escAttr should be removed in favor of escapeHtml');
});

test('escapeHtml escapes &, <, >, ", and \' safely', () => {
  const { exports } = loadWebviewRuntime();
  assert.equal(exports.escapeHtml(`a&b<c>d"e'f`), 'a&amp;b&lt;c&gt;d&quot;e&#39;f');
  assert.equal(exports.escapeHtml(null), '');
  assert.equal(exports.escapeHtml(undefined), '');
  assert.equal(exports.escapeHtml(42), '42');
});

test('safeCssColor allows only safe hex colors and allowlisted CSS variables', () => {
  const { exports } = loadWebviewRuntime();
  assert.equal(exports.safeCssColor('#38bdf8'), '#38bdf8');
  assert.equal(exports.safeCssColor('#abc'), '#abc');
  assert.equal(exports.safeCssColor('var(--primary)'), 'var(--primary)');
  assert.equal(exports.safeCssColor('var(--error)'), 'var(--error)');

  assert.equal(exports.safeCssColor('#ff0000" onclick="alert(1)', '#38bdf8'), '#38bdf8');
  assert.equal(exports.safeCssColor('url(javascript:alert(1))', '#38bdf8'), '#38bdf8');
  assert.equal(exports.safeCssColor('var(--unknown)', '#38bdf8'), '#38bdf8');
  assert.equal(exports.safeCssColor('red; background:url(x)', '#38bdf8'), '#38bdf8');
  assert.equal(exports.safeCssColor(null, '#38bdf8'), '#38bdf8');
});

test('all rendering functions escape untrusted telemetry in EN and TR modes', () => {
  for (const lang of ['en', 'tr']) {
    const { exports, elements } = loadWebviewRuntime();
    const fixture = buildAdversarialFixture();

    exports.state.lang = lang;
    exports.state.leadOrchId = fixture.orchId;
    exports.state.selectedId = fixture.orchId;
    exports.state.agents = fixture.agents;
    exports.state.feed = fixture.feed;
    exports.state.quotaGuard = fixture.quotaGuard;

    // 1. renderWorkstationButton
    const btnHtml = exports.renderWorkstationButton(fixture.agents[0]);
    assertNoRawInjection(btnHtml, `[${lang}] renderWorkstationButton`);
    assert.ok(btnHtml.includes('&lt;span data-xss-canary=&quot;1&quot;&gt;x&lt;/span&gt;'));
    assert.ok(btnHtml.includes('fill="#38bdf8"'), 'Invalid shirtColor should fall back to safe default');

    // 2. renderStudioView (includes collapsed overflow compact pills for >4 swarm agents)
    exports.renderStudioView();
    const studioHtml = elements.get('studio-view').innerHTML;
    assertNoRawInjection(studioHtml, `[${lang}] renderStudioView`);
    assert.ok(studioHtml.includes('&lt;span data-xss-canary=&quot;1&quot;&gt;x&lt;/span&gt;'));

    // 3. renderMapView
    exports.renderMapView();
    const mapHtml = elements.get('map-view').innerHTML;
    assertNoRawInjection(mapHtml, `[${lang}] renderMapView`);
    assert.ok(mapHtml.includes('&lt;span data-xss-canary=&quot;1&quot;&gt;x&lt;/span&gt;'));

    // 4. renderInspector
    exports.renderInspector();
    const historyHtml = elements.get('insp-history').innerHTML;
    assertNoRawInjection(historyHtml, `[${lang}] renderInspector`);
    assert.ok(historyHtml.includes('&lt;span data-xss-canary=&quot;1&quot;&gt;x&lt;/span&gt;'));
    // textContent fields must remain raw (not double-escaped)
    assert.ok(elements.get('insp-human-summary').textContent.includes(CANARY));

    // 5. renderFeed
    exports.renderFeed();
    const feedHtml = elements.get('live-feed').innerHTML;
    assertNoRawInjection(feedHtml, `[${lang}] renderFeed`);
    assert.ok(feedHtml.includes('&lt;span data-xss-canary=&quot;1&quot;&gt;x&lt;/span&gt;'));

    // 6. renderQuotaGuardCard
    const qgHtml = exports.renderQuotaGuardCard(exports.t());
    assertNoRawInjection(qgHtml, `[${lang}] renderQuotaGuardCard`);
    assert.ok(qgHtml.includes('v0.4.0&lt;span data-xss-canary=&quot;1&quot;&gt;x&lt;/span&gt;'));
    assert.ok(qgHtml.includes('balanced&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));

    // 7. renderContextView
    exports.renderContextView();
    const ctxHtml = elements.get('context-view').innerHTML;
    assertNoRawInjection(ctxHtml, `[${lang}] renderContextView`);
    assert.ok(ctxHtml.includes('&lt;span data-xss-canary=&quot;1&quot;&gt;x&lt;/span&gt;'));
    assert.ok(ctxHtml.includes('model-a&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
  }
});

test('data-agent-id click binding and [data-tip] tooltip work with special characters', () => {
  const { exports, elements } = loadWebviewRuntime();
  const fixture = buildAdversarialFixture();

  exports.state.leadOrchId = fixture.orchId;
  exports.state.selectedId = fixture.orchId;
  exports.state.agents = fixture.agents;
  exports.state.feed = fixture.feed;
  exports.state.quotaGuard = fixture.quotaGuard;

  exports.renderStudioView();
  const studioButtons = elements.get('studio-view')._lastAgentButtons;
  const childBtn = studioButtons.find((b) => b.dataset.agentId === fixture.childId);
  assert.ok(childBtn, 'Child button with special-character data-agent-id should be found and decoded');

  childBtn.dispatchEvent('click');
  assert.equal(exports.state.selectedId, fixture.childId, 'Clicking button should select exact raw agent ID');

  // Verify tooltip assigns textContent (never innerHTML)
  const tipTarget = createMockElement();
  tipTarget.dataset.tip = `Swap: ${CANARY} & ${ATTR_BREAKOUT}`;
  exports.showTooltip(tipTarget);
  assert.equal(exports.elTooltip.textContent, tipTarget.dataset.tip);
  assert.equal(exports.elTooltip.innerHTML, '');
});

function extractStyleBlock(html) {
  const match = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(match, 'Expected inline <style> block in index.html');
  return match[1];
}

function parseCssVars(cssBlock) {
  const vars = {};
  for (const m of cssBlock.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[m[1]] = m[2].trim();
  }
  return vars;
}

function hexToRgb(hex) {
  const clean = hex.replace(/^#/, '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean;
  assert.match(full, /^[0-9a-f]{6}$/i, `Expected 6-digit hex color, got ${hex}`);
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const [bright, dark] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (bright + 0.05) / (dark + 0.05);
}

test('dual color-scheme tokens and WCAG contrast ratios pass in dark and light modes', () => {
  const css = extractStyleBlock(HTML_SRC);

  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  assert.ok(rootMatch, 'Expected :root token block');
  assert.match(rootMatch[1], /color-scheme\s*:\s*dark light\s*;/, ':root must retain color-scheme: dark light');

  const lightMatch = css.match(/@media\s*\(\s*prefers-color-scheme\s*:\s*light\s*\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/);
  assert.ok(lightMatch, 'Expected @media (prefers-color-scheme: light) :root override block');

  const darkVars = parseCssVars(rootMatch[1]);
  const lightVars = { ...darkVars, ...parseCssVars(lightMatch[1]) };

  // Required dark focus tokens
  assert.equal(darkVars['--focus-ring'], '#7dd3fc');
  assert.equal(darkVars['--focus-ring-offset'], '#0b0f17');

  // Required light surface, text, primary, secondary, accent, and focus tokens
  const expectedLightTokens = {
    '--background': '#f8fafc',
    '--content': '#f1f5f9',
    '--card': '#ffffff',
    '--card-border': '#cbd5e1',
    '--border': '#94a3b8',
    '--foreground': '#0f172a',
    '--muted-foreground': '#475569',
    '--primary': '#0284c7',
    '--primary-foreground': '#ffffff',
    '--secondary': '#e2e8f0',
    '--secondary-foreground': '#0f172a',
    '--accent': '#dbeafe',
    '--focus-ring': '#0369a1',
    '--focus-ring-offset': '#ffffff',
  };
  for (const [token, expected] of Object.entries(expectedLightTokens)) {
    assert.equal(lightVars[token], expected, `Light token ${token} should equal ${expected}`);
  }

  // WCAG 2.2 SC 1.4.11: Focus ring >= 3:1 against all adjacent surfaces in both schemes
  for (const [schemeName, vars] of [['dark', darkVars], ['light', lightVars]]) {
    for (const surface of ['--background', '--content', '--card', '--secondary', '--focus-ring-offset']) {
      const ratio = contrastRatio(vars['--focus-ring'], vars[surface]);
      assert.ok(
        ratio >= 3.0,
        `${schemeName} --focus-ring (${vars['--focus-ring']}) vs ${surface} (${vars[surface]}) must be >= 3:1, got ${ratio.toFixed(2)}:1`
      );
    }
  }

  // WCAG 2.2 Technique C40 contrast bounds on active primary controls
  assert.ok(contrastRatio(lightVars['--focus-ring'], lightVars['--secondary']) >= 4.8);
  assert.ok(contrastRatio(lightVars['--focus-ring'], lightVars['--focus-ring-offset']) >= 5.9);
  assert.ok(contrastRatio(darkVars['--focus-ring'], darkVars['--secondary']) >= 8.7);
  assert.ok(contrastRatio(darkVars['--focus-ring'], darkVars['--focus-ring-offset']) >= 11.4);

  // WCAG 2.2 SC 1.4.3: Primary text, muted labels, and status text >= 4.5:1 on light surfaces
  for (const surface of ['--card', '--content', '--background']) {
    for (const textToken of ['--foreground', '--muted-foreground', '--success', '--warning', '--error']) {
      const ratio = contrastRatio(lightVars[textToken], lightVars[surface]);
      assert.ok(
        ratio >= 4.5,
        `light ${textToken} (${lightVars[textToken]}) on ${surface} (${lightVars[surface]}) must be >= 4.5:1, got ${ratio.toFixed(2)}:1`
      );
    }
  }
});

test('focus-visible, C40 active halo, inset clipped rings, and forced-colors rules are defined', () => {
  const css = extractStyleBlock(HTML_SRC);

  // Shared G195 :focus-visible rule
  assert.match(
    css,
    /button:focus-visible,\s*summary:focus-visible,\s*\[tabindex\]:not\(\[tabindex="-1"\]\):focus-visible,\s*a\[href\]:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus-ring\);[^}]*outline-offset:\s*2px;/s
  );

  // C40 halo on active primary controls and selected desk cards
  assert.match(
    css,
    /\.seg-btn\.active:focus-visible,\s*\.btn-action\.primary:focus-visible,\s*\.desk-card\.selected:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus-ring\);[^}]*box-shadow:\s*0 0 0 2px var\(--focus-ring-offset\);/s
  );

  // Inset focus rings for overflow:hidden ancestors (.floor-box .desk-card and .panel-flush .seg-btn)
  assert.match(
    css,
    /\.floor-box \.desk-card:focus-visible,[\s\S]*?\.panel-flush \.seg-btn:focus-visible[\s\S]*?\{[^}]*outline:\s*2px solid var\(--focus-ring\);[^}]*outline-offset:\s*-2px;[^}]*box-shadow:\s*inset 0 0 0 4px var\(--focus-ring-offset\);/s
  );

  // Forced-colors mode preserves solid 2px focus outlines (outer and inset)
  const forcedStart = css.indexOf('@media (forced-colors: active)');
  assert.ok(forcedStart !== -1, 'Expected @media (forced-colors: active) block');
  const forcedBlock = css.slice(forcedStart);
  assert.match(forcedBlock, /outline:\s*2px solid Highlight;/);
  assert.match(forcedBlock, /outline-offset:\s*2px;/);
  assert.match(forcedBlock, /outline-offset:\s*-2px;/);
});

test('tooltips, workstation SVGs, and timeline charts use theme-aware CSS variables', () => {
  const css = extractStyleBlock(HTML_SRC);
  assert.match(css, /\.agy-tooltip\s*\{[^}]*box-shadow:\s*0 6px 18px var\(--tooltip-shadow\);/s);

  const { exports } = loadWebviewRuntime();

  const activeSvg = exports.buildPixelWorkstationSVG({
    shirtColor: '#06b6d4',
    provider: 'antigravity',
    status: 'active',
    stateKind: 'exec',
    propType: 'board',
  }, true);
  assert.ok(activeSvg.includes('fill="var(--svg-floor-shadow)"'));
  assert.ok(activeSvg.includes('fill="var(--svg-chair)"'));
  assert.ok(activeSvg.includes('fill="var(--svg-monitor)"'));
  assert.ok(activeSvg.includes('fill="var(--success)"'));
  assert.ok(activeSvg.includes('fill="var(--svg-frame)"'));
  assert.ok(activeSvg.includes('fill="var(--primary)"'));

  const idleSvg = exports.buildPixelWorkstationSVG({
    shirtColor: '#8b5cf6',
    provider: 'copilot',
    status: 'idle',
    stateKind: 'idle',
    propType: 'coffee',
  }, false);
  assert.ok(idleSvg.includes('fill="var(--svg-screen-idle)"'));
  assert.ok(idleSvg.includes('fill="var(--svg-mug)"'));
  assert.ok(idleSvg.includes('fill="var(--muted-foreground)"'));

  const chartSvg = exports.buildTimelineChartSVG(
    [{ step: 1, time: '14:40:00', used: 38200 }, { step: 2, time: '14:45:00', used: 178400 }],
    1000000,
    'var(--primary)'
  );
  assert.ok(chartSvg.includes('stroke="var(--chart-grid)"'));
  assert.ok(chartSvg.includes('style="stop-color:var(--primary); stop-opacity:0.32"'));
  assert.ok(chartSvg.includes('stroke="var(--content)"'));
});

function parseCssRuleBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([\\s\\S]*?)\\}`, 'm');
  const match = css.match(re);
  assert.ok(match, `Expected CSS rule block for selector "${selector}"`);
  return match[1];
}

// --- PR #3: WCAG 2.2 AA semantic contrast tokens ---
test('WCAG 2.2 AA contrast ratios hold for all semantic border, track, and text tokens in dark and light modes', () => {
  const css = extractStyleBlock(HTML_SRC);
  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  const lightMatch = css.match(/@media\s*\(\s*prefers-color-scheme\s*:\s*light\s*\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/);
  const darkTokens = parseCssVars(rootMatch[1]);
  const lightTokens = { ...darkTokens, ...parseCssVars(lightMatch[1]) };

  const surfaces = ['--background', '--content', '--card', '--secondary'];
  const nonTextTokens = ['--border-interactive', '--border-interactive-hover', '--track-border'];
  const textTokens = ['--foreground', '--secondary-foreground', '--muted-foreground', '--muted-subtle'];

  for (const [schemeName, tokens] of [['dark', darkTokens], ['light', lightTokens]]) {
    for (const token of nonTextTokens) {
      assert.ok(tokens[token], `[${schemeName}] Missing non-text contrast token ${token}`);
      for (const surface of surfaces) {
        const ratio = contrastRatio(tokens[token], tokens[surface]);
        assert.ok(
          ratio >= 3.0,
          `[${schemeName}] ${token} (${tokens[token]}) on ${surface} (${tokens[surface]}) has contrast ${ratio.toFixed(2)}:1 (< 3.0:1)`
        );
      }
    }
    for (const surface of surfaces) {
      const resting = contrastRatio(tokens['--border-interactive'], tokens[surface]);
      const hover = contrastRatio(tokens['--border-interactive-hover'], tokens[surface]);
      assert.ok(hover > resting, `[${schemeName}] --border-interactive-hover must exceed --border-interactive on ${surface}`);
    }
    for (const token of textTokens) {
      assert.ok(tokens[token], `[${schemeName}] Missing text contrast token ${token}`);
      for (const surface of surfaces) {
        const ratio = contrastRatio(tokens[token], tokens[surface]);
        assert.ok(
          ratio >= 4.5,
          `[${schemeName}] ${token} (${tokens[token]}) on ${surface} (${tokens[surface]}) has contrast ${ratio.toFixed(2)}:1 (< 4.5:1)`
        );
      }
    }
  }
});

test('interactive controls use semantic contrast tokens and avoid alpha dimming', () => {
  const css = extractStyleBlock(HTML_SRC);

  const interactiveBorderSelectors = [
    '.seg-group',
    '.desk-card',
    '.feed-item',
    '.btn-action',
    '.ctx-pill-btn',
    '.ctx-metric-card[data-tip]',
    '.tip-icon',
    '.qg-mode-badge.disabled',
  ];
  for (const selector of interactiveBorderSelectors) {
    const body = parseCssRuleBlock(css, selector);
    assert.match(body, /border(?:-color)?\s*:\s*[^;]*var\(--border-interactive\)/, `${selector} must use var(--border-interactive)`);
  }

  assert.match(parseCssRuleBlock(css, '.desk-card:hover'), /border-color\s*:\s*var\(--border-interactive-hover\)/);
  assert.match(parseCssRuleBlock(css, '.ctx-bar-track'), /border\s*:\s*1px\s+solid\s+var\(--track-border\)/);
  assert.match(parseCssRuleBlock(css, '.qg-mode-badge.disabled'), /color\s*:\s*var\(--muted-subtle\)/);
  assert.match(parseCssRuleBlock(css, '.qg-hint-line'), /color\s*:\s*var\(--muted-subtle\)/);

  for (const selector of ['.tip-icon', '.qg-mode-badge.disabled', '.qg-hint-line']) {
    const body = parseCssRuleBlock(css, selector);
    const opacityMatch = body.match(/opacity\s*:\s*([0-9.]+)/);
    if (opacityMatch) {
      assert.ok(Number(opacityMatch[1]) >= 1, `${selector} must not dim contrast with opacity < 1`);
    }
  }
});

// --- PR #4: Reduced-motion media query & persistent header toggle ---
test('index.html defines reduced-motion CSS rules and native header motion toggle button', () => {
  assert.match(HTML_SRC, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(HTML_SRC, /:root\[data-reduce-motion="true"\]\s+\.pulse-soft/);
  assert.match(HTML_SRC, /:root\[data-reduce-motion="true"\]\s+\.screen-live/);
  assert.match(HTML_SRC, /:root\[data-reduce-motion="true"\]\s+\.steam-live/);
  assert.match(HTML_SRC, /<button\s+id="btn-motion-toggle"\s+type="button"\s+class="seg-btn"\s+aria-pressed="false">/);
});

test('reduced-motion initialization falls back to prefers-reduced-motion and respects localStorage', () => {
  const osReduced = loadWebviewRuntime({ prefersReducedMotion: true });
  assert.equal(osReduced.exports.state.reduceMotion, true);
  assert.equal(osReduced.document.documentElement.getAttribute('data-reduce-motion'), 'true');
  assert.equal(osReduced.elements.get('btn-motion-toggle').attributes['aria-pressed'], 'true');

  const osNormal = loadWebviewRuntime({ prefersReducedMotion: false });
  assert.equal(osNormal.exports.state.reduceMotion, false);
  assert.equal(osNormal.document.documentElement.getAttribute('data-reduce-motion'), 'false');
  assert.equal(osNormal.elements.get('btn-motion-toggle').attributes['aria-pressed'], 'false');

  const savedTrue = loadWebviewRuntime({ prefersReducedMotion: false, storage: { agy_studio_reduce_motion: 'true' } });
  assert.equal(savedTrue.exports.state.reduceMotion, true);
  assert.equal(savedTrue.document.documentElement.getAttribute('data-reduce-motion'), 'true');

  const savedFalse = loadWebviewRuntime({ prefersReducedMotion: true, storage: { agy_studio_reduce_motion: 'false' } });
  assert.equal(savedFalse.exports.state.reduceMotion, false);
  assert.equal(savedFalse.document.documentElement.getAttribute('data-reduce-motion'), 'false');

  const restricted = loadWebviewRuntime({ prefersReducedMotion: true, throwOnStorage: true });
  assert.equal(restricted.exports.state.reduceMotion, true);
  assert.doesNotThrow(() => restricted.elements.get('btn-motion-toggle').dispatchEvent('click'));
  assert.equal(restricted.exports.state.reduceMotion, false);
});

test('motion toggle persists preference and preserves state across EN/TR language switches', () => {
  const { exports, elements, document, storageMap } = loadWebviewRuntime({ prefersReducedMotion: false });
  const toggleBtn = elements.get('btn-motion-toggle');

  assert.equal(toggleBtn.textContent, 'Pause Motion');
  assert.equal(toggleBtn.attributes['aria-pressed'], 'false');

  toggleBtn.dispatchEvent('click');
  assert.equal(exports.state.reduceMotion, true);
  assert.equal(document.documentElement.getAttribute('data-reduce-motion'), 'true');
  assert.equal(toggleBtn.attributes['aria-pressed'], 'true');
  assert.equal(storageMap.get('agy_studio_reduce_motion'), 'true');
  assert.ok(toggleBtn.className.includes('active'));

  exports.setLang('tr');
  assert.equal(toggleBtn.textContent, 'Hareketi Durdur');
  assert.equal(exports.state.reduceMotion, true);
  assert.equal(toggleBtn.attributes['aria-pressed'], 'true');

  exports.setLang('en');
  assert.equal(toggleBtn.textContent, 'Pause Motion');
  toggleBtn.dispatchEvent('click');
  assert.equal(exports.state.reduceMotion, false);
  assert.equal(document.documentElement.getAttribute('data-reduce-motion'), 'false');
  assert.equal(toggleBtn.attributes['aria-pressed'], 'false');
  assert.equal(storageMap.get('agy_studio_reduce_motion'), 'false');
});

// --- PR #8: 24px minimum target sizes ---
test('defines shared --target-min-size token and enforces 24px minimum targets across control families', () => {
  const css = extractStyleBlock(HTML_SRC);
  assert.match(parseCssRuleBlock(css, ':root'), /--target-min-size:\s*24px\s*;/);

  for (const selector of ['.seg-btn', '.ctx-pill-btn', '.btn-toggle-swarm-expand']) {
    const body = parseCssRuleBlock(css, selector);
    assert.match(body, /display:\s*inline-flex\s*;/);
    assert.match(body, /align-items:\s*center\s*;/);
    assert.match(body, /min-height:\s*var\(--target-min-size\)\s*;/);
    assert.match(body, /min-width:\s*var\(--target-min-size\)\s*;/);
  }

  const summaryBody = parseCssRuleBlock(css, 'details > summary');
  assert.match(summaryBody, /min-height:\s*var\(--target-min-size\)\s*;/);
  assert.match(summaryBody, /align-items:\s*center\s*;/);

  const deskPillBody = parseCssRuleBlock(css, '.desk-btn.status-pill');
  assert.match(deskPillBody, /min-height:\s*var\(--target-min-size\)\s*;/);
  assert.match(deskPillBody, /min-width:\s*var\(--target-min-size\)\s*;/);
  assert.match(deskPillBody, /padding:\s*3px 8px\s*;/);

  const statusPillBody = parseCssRuleBlock(css, '.status-pill');
  assert.doesNotMatch(statusPillBody, /min-height:\s*var\(--target-min-size\)/);

  const hasTipBody = parseCssRuleBlock(css, '.has-tip[data-tip]');
  assert.match(hasTipBody, /min-height:\s*var\(--target-min-size\)\s*;/);
  assert.match(hasTipBody, /min-width:\s*var\(--target-min-size\)\s*;/);

  const { exports, elements } = loadWebviewRuntime();
  const fixture = buildAdversarialFixture();
  exports.state.leadOrchId = fixture.orchId;
  exports.state.selectedId = fixture.orchId;
  exports.state.agents = fixture.agents;
  exports.state.feed = fixture.feed;
  exports.state.quotaGuard = fixture.quotaGuard;

  exports.renderStudioView();
  const studioHtml = elements.get('studio-view').innerHTML;
  assert.match(studioHtml, /class="desk-btn status-pill(?:\s+selected)?"/);
  assert.doesNotMatch(studioHtml, /class="desk-btn status-pill[^"]*"[^>]*style="[^"]*padding:/);
  assert.match(studioHtml, /<button type="button" class="btn-toggle-swarm-expand"/);
});

// --- PR #10: Accessible SVG timeline & collapsible data table ---
test('buildTimelineChartSVG emits accessible SVG semantics in EN and TR and localized empty state', () => {
  const { exports } = loadWebviewRuntime();
  const sample = [
    { step: 1, time: '14:40:00', used: 38200 },
    { step: 3, time: '14:42:10', used: 62500 },
    { step: 5, time: '14:44:22', used: 178400 },
  ];

  for (const lang of ['en', 'tr']) {
    exports.state.lang = lang;
    const d = exports.t();

    const svgHtml = exports.buildTimelineChartSVG(sample, 1000000, 'var(--primary)');
    assert.match(svgHtml, /<svg[^>]*role="img"/);
    assert.match(svgHtml, /<svg[^>]*aria-labelledby="ctx-timeline-title"/);
    assert.match(svgHtml, /<svg[^>]*aria-describedby="ctx-timeline-desc"/);
    assert.ok(svgHtml.includes(`<title id="ctx-timeline-title">${exports.escapeHtml(d.ctxTimelineChartTitle)}</title>`));
    assert.ok(svgHtml.includes(`<desc id="ctx-timeline-desc">${exports.escapeHtml(d.ctxTimelineChartDesc(3, '38.2k', '178.4k', '178.4k'))}</desc>`));
    assert.match(svgHtml, /<line aria-hidden="true"/);
    assert.match(svgHtml, /<path aria-hidden="true"/);
    assert.match(svgHtml, /<circle aria-hidden="true"/);

    const titleIdx = svgHtml.indexOf('<title id="ctx-timeline-title">');
    const descIdx = svgHtml.indexOf('<desc id="ctx-timeline-desc">');
    const defsIdx = svgHtml.indexOf('<defs>');
    assert.ok(titleIdx > 0 && descIdx > titleIdx && defsIdx > descIdx);

    const emptyHtml = exports.buildTimelineChartSVG([{ step: 1, time: '14:40:00', used: 1000 }], 1000000, 'var(--primary)');
    assert.ok(emptyHtml.includes(exports.escapeHtml(d.ctxTimelineEmpty)));
    assert.ok(!emptyHtml.includes('>—<'));
  }
});

test('renderContextView renders collapsible timeline data table, escapes timeline fields, and preserves open state', () => {
  const { exports, elements } = loadWebviewRuntime();
  const timeline = [
    { step: `1${CANARY}`, time: `14:40:00${ATTR_BREAKOUT}`, used: 38200 },
    { step: 2, time: '14:45:00', used: 178400 },
  ];
  exports.state.agents = [{
    id: 'orch-1',
    name: 'Argon',
    modelBadge: 'Gemini 4',
    role: 'Orchestrator',
    provider: 'antigravity',
    providerLabel: 'Antigravity',
    category: 'orchestrator',
    status: 'active',
    stateKind: 'plan',
    humanStatus: 'Planning',
    humanSummary: 'Planning',
    tool: 'read_file',
    target: 'file.ts',
    thinking: '',
    tokens: 10000,
    elapsedSec: 30,
    shirtColor: '#38bdf8',
    parentId: null,
    parentName: null,
    propType: 'board',
    history: [],
    contextWindow: {
      used: 178400,
      limit: 1000000,
      percent: 17.8,
      lastInput: 4000,
      lastCacheRead: 170000,
      lastOutput: 1200,
      cacheHitRate: 97.7,
      swapCount: 0,
      lastSwap: null,
      totalTurns: 2,
      timeline,
      topSpikes: [],
    },
  }];
  exports.state.leadOrchId = 'orch-1';
  exports.state.selectedId = 'orch-1';

  for (const lang of ['en', 'tr']) {
    exports.state.lang = lang;
    exports.state.timelineTableOpen = false;
    exports.renderContextView();
    const d = exports.t();
    const collapsedHtml = elements.get('context-view').innerHTML;

    assertNoRawInjection(collapsedHtml, `[${lang}] timeline table`);
    assert.ok(collapsedHtml.includes('<details class="ctx-timeline-details">'));
    assert.ok(collapsedHtml.includes('<summary class="ctx-timeline-summary">'));
    assert.ok(collapsedHtml.includes(exports.escapeHtml(d.ctxTimelineTableToggle(2))));
    assert.ok(collapsedHtml.includes(`<caption>${exports.escapeHtml(d.ctxTimelineTableCaption)}</caption>`));
    assert.ok(collapsedHtml.includes(`<th scope="col">${exports.escapeHtml(d.ctxColStep)}</th>`));
    assert.ok(collapsedHtml.includes(`<th scope="col">${exports.escapeHtml(d.ctxColTime)}</th>`));
    assert.ok(collapsedHtml.includes(`<th scope="col" class="num">${exports.escapeHtml(d.ctxColTokens)}</th>`));
    assert.ok(collapsedHtml.includes('38.2k'));
    assert.ok(collapsedHtml.includes('178.4k'));

    exports.state.timelineTableOpen = true;
    exports.renderContextView();
    assert.ok(elements.get('context-view').innerHTML.includes('<details class="ctx-timeline-details" open>'));
  }
});

// --- PR #11: Accessible tooltip controller & semantic button triggers ---
test('all 17 tooltip triggers render semantic buttons with aria-hidden tip icons and no tabindex="0"', () => {
  const { exports, elements } = loadWebviewRuntime();
  const fixture = buildAdversarialFixture();

  exports.state.leadOrchId = fixture.orchId;
  exports.state.selectedId = fixture.orchId;
  exports.state.agents = fixture.agents;
  exports.state.feed = fixture.feed;
  exports.state.quotaGuard = fixture.quotaGuard;

  exports.renderContextView();
  const ctxHtml = elements.get('context-view').innerHTML;

  exports.state.quotaGuard = { ...fixture.quotaGuard, stats: null };
  const qgEmptyStatsHtml = exports.renderQuotaGuardCard(exports.t());

  const combinedHtml = `${ctxHtml}\n${qgEmptyStatsHtml}`;

  const dataTipMatches = [...combinedHtml.matchAll(/<([a-z0-9-]+)\b([^>]*\bdata-tip="[^"]*"[^>]*)>/gi)];
  assert.equal(dataTipMatches.length, 18, 'Expected 16 triggers in populated Context+QG plus 2 in empty-stats QG');
  for (const [, tag, attrs] of dataTipMatches) {
    assert.equal(tag.toLowerCase(), 'button', `Expected <button> for [data-tip] trigger, got <${tag}>`);
    assert.match(attrs, /\btype="button"/, 'Tooltip trigger button must specify type="button"');
    assert.doesNotMatch(attrs, /\btabindex="0"/, 'Semantic button trigger must not carry redundant tabindex="0"');
  }

  assert.doesNotMatch(combinedHtml, /\btabindex="0"/);

  const tipIconMatches = [...combinedHtml.matchAll(/<span\b([^>]*\bclass="[^"]*\btip-icon\b[^"]*"[^>]*)>\?<\/span>/gi)];
  assert.equal(tipIconMatches.length, 18);
  for (const [, attrs] of tipIconMatches) {
    assert.match(attrs, /\baria-hidden="true"/);
  }
});

test('shared tooltip controller manages hidden state, aria-describedby, Escape dismissal, hover persistence, and re-render cleanup', () => {
  const { exports, elements, document, flushTimers, pendingTimers } = loadWebviewRuntime();
  const { elTooltip, showTooltip, hideTooltip } = exports;

  assert.equal(elTooltip.id, 'agy-tooltip');
  assert.equal(elTooltip.getAttribute('role'), 'tooltip');
  assert.equal(elTooltip.hidden, true);
  assert.equal(elTooltip.textContent, '');
  assert.equal(elTooltip.classList.contains('visible'), false);

  const triggerA = createMockElement('trigger-a');
  triggerA.dataset.tip = 'Explains Cache Hit Rate';
  document.activeElement = triggerA;
  document.dispatchEvent('focusin', { target: triggerA });

  assert.equal(elTooltip.hidden, false);
  assert.equal(elTooltip.textContent, 'Explains Cache Hit Rate');
  assert.equal(elTooltip.classList.contains('visible'), true);
  assert.equal(triggerA.getAttribute('aria-describedby'), 'agy-tooltip');

  const triggerB = createMockElement('trigger-b');
  triggerB.dataset.tip = 'Explains Loop Brakes';
  document.activeElement = triggerB;
  showTooltip(triggerB);

  assert.equal(triggerA.getAttribute('aria-describedby'), null);
  assert.equal(triggerB.getAttribute('aria-describedby'), 'agy-tooltip');
  assert.equal(elTooltip.textContent, 'Explains Loop Brakes');

  document.dispatchEvent('keydown', { key: 'Escape' });
  assert.equal(elTooltip.hidden, true);
  assert.equal(elTooltip.textContent, '');
  assert.equal(elTooltip.classList.contains('visible'), false);
  assert.equal(triggerB.getAttribute('aria-describedby'), null);
  assert.equal(document.activeElement, triggerB);

  document.activeElement = null;
  document.dispatchEvent('mouseover', { target: triggerA });
  assert.equal(elTooltip.hidden, false);
  assert.equal(triggerA.getAttribute('aria-describedby'), 'agy-tooltip');

  const gapEl = createMockElement('gap');
  document.dispatchEvent('mouseout', { target: triggerA, relatedTarget: gapEl });
  document.dispatchEvent('mouseover', { target: gapEl });
  assert.equal(elTooltip.hidden, false);
  assert.equal(pendingTimers.size, 1);

  elTooltip.dispatchEvent('mouseenter', { target: elTooltip });
  assert.equal(pendingTimers.size, 0);
  assert.equal(elTooltip.hidden, false);

  elTooltip.dispatchEvent('mouseleave', { target: elTooltip, relatedTarget: gapEl });
  assert.equal(pendingTimers.size, 1);
  flushTimers();
  assert.equal(elTooltip.hidden, true);
  assert.equal(elTooltip.textContent, '');
  assert.equal(triggerA.getAttribute('aria-describedby'), null);

  const fixture = buildAdversarialFixture();
  exports.state.leadOrchId = fixture.orchId;
  exports.state.selectedId = fixture.orchId;
  exports.state.agents = fixture.agents;
  exports.state.quotaGuard = fixture.quotaGuard;

  showTooltip(triggerA);
  triggerA.isConnected = false;
  exports.renderContextView();
  assert.equal(elTooltip.hidden, true);
  assert.equal(elTooltip.textContent, '');
  assert.equal(triggerA.getAttribute('aria-describedby'), null);

  const ctxEl = elements.get('context-view');
  const origContains = ctxEl.contains;
  triggerA.isConnected = true;
  ctxEl.contains = (node) => node === triggerA;
  showTooltip(triggerA);
  assert.equal(elTooltip.hidden, false);
  exports.renderContextView();
  ctxEl.contains = origContains;
  assert.equal(elTooltip.hidden, true);
  assert.equal(elTooltip.textContent, '');
  assert.equal(triggerA.getAttribute('aria-describedby'), null);

  hideTooltip();
  assert.equal(elTooltip.hidden, true);
});

// --- PR #12: Shared ARIA helpers, WAI-ARIA tablists, headings, landmarks ---
test('index.html defines semantic headings, named landmarks, and WAI-ARIA tablists', () => {
  assert.match(HTML_SRC, /<h1\s+class="title">AGY Studio<\/h1>/);
  assert.match(HTML_SRC, /<div\s+id="scope-group"[^>]*role="group"[^>]*aria-label=/);
  assert.match(HTML_SRC, /<div\s+id="view-tablist"[^>]*role="tablist"[^>]*aria-label=/);
  assert.match(HTML_SRC, /<div\s+id="lang-group"[^>]*role="group"[^>]*aria-label=/);
  assert.match(HTML_SRC, /<nav\s+id="filter-bar"[^>]*aria-label=/);
  assert.match(HTML_SRC, /<main\s+id="main-stage"/);
  assert.match(HTML_SRC, /<div\s+id="studio-view"[^>]*role="tabpanel"[^>]*aria-labelledby="btn-view-studio"/);
  assert.match(HTML_SRC, /<div\s+id="map-view"[^>]*role="tabpanel"[^>]*aria-labelledby="btn-view-map"/);
  assert.match(HTML_SRC, /<div\s+id="context-view"[^>]*role="tabpanel"[^>]*aria-labelledby="btn-view-context"/);
  assert.match(HTML_SRC, /<section\s+id="inspector-section"[^>]*aria-label=/);
  assert.match(HTML_SRC, /<div\s+id="inspector-tablist"[^>]*role="tablist"[^>]*aria-label=/);
  assert.match(HTML_SRC, /<div\s+id="panel-selected"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-selected"/);
  assert.match(HTML_SRC, /<div\s+id="panel-feed"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-feed"/);
  assert.match(HTML_SRC, /<aside\s+id="tools-landmark"[^>]*aria-label=/);
});

test('shared ARIA helpers sync toggle groups, tablists, keyboard navigation, and selection state', () => {
  const { exports, elements } = loadWebviewRuntime();

  const btnA = createMockElement('a');
  const btnB = createMockElement('b');
  exports.syncToggleGroup([[btnA, true], [btnB, false]]);
  assert.equal(btnA.attributes['aria-pressed'], 'true');
  assert.equal(btnA.classList.contains('active'), true);
  assert.equal(btnB.attributes['aria-pressed'], 'false');
  assert.equal(btnB.classList.contains('active'), false);

  const tab1 = createMockElement('t1');
  const tab2 = createMockElement('t2');
  const panel1 = createMockElement('p1');
  const panel2 = createMockElement('p2');
  exports.syncTablist([
    { tab: tab1, panel: panel1, active: false },
    { tab: tab2, panel: panel2, active: true },
  ]);
  assert.equal(tab1.attributes['aria-selected'], 'false');
  assert.equal(tab1.attributes['tabindex'], '-1');
  assert.equal(panel1.classList.contains('hidden'), true);
  assert.equal(tab2.attributes['aria-selected'], 'true');
  assert.equal(tab2.attributes['tabindex'], '0');
  assert.equal(panel2.classList.contains('hidden'), false);

  const focused = [];
  const tabs = [0, 1, 2].map((i) => {
    const el = createMockElement(`tab-${i}`);
    el.focus = () => focused.push(i);
    return el;
  });
  const activated = [];
  exports.bindTablistKeyboard(tabs, (idx) => activated.push(idx));

  tabs[0].dispatchEvent('keydown', { key: 'ArrowRight', preventDefault() {} });
  tabs[0].dispatchEvent('keydown', { key: 'ArrowLeft', preventDefault() {} });
  tabs[1].dispatchEvent('keydown', { key: 'End', preventDefault() {} });
  tabs[2].dispatchEvent('keydown', { key: 'Home', preventDefault() {} });
  assert.deepEqual(activated, [1, 2, 2, 0]);
  assert.deepEqual(focused, [1, 2, 2, 0]);

  exports.state.lang = 'en';
  exports.renderHeader();
  assert.equal(elements.get('scope-group').attributes['aria-label'], 'Chat scope');
  assert.equal(elements.get('filter-bar').attributes['aria-label'], 'Agent category filters');
  assert.equal(elements.get('tools-landmark').attributes['aria-label'], 'Data source and demo tools');

  exports.state.lang = 'tr';
  exports.renderHeader();
  assert.equal(elements.get('scope-group').attributes['aria-label'], 'Sohbet kapsamı');
  assert.equal(elements.get('filter-bar').attributes['aria-label'], 'Ajan kategori filtreleri');
  assert.equal(elements.get('tools-landmark').attributes['aria-label'], 'Veri kaynağı ve demo araçları');
});

test('dynamic renderers emit aria-pressed on selectable cards and aria-expanded/aria-controls on swarm toggle', () => {
  const { exports, elements } = loadWebviewRuntime();
  const fixture = buildAdversarialFixture();
  exports.state.leadOrchId = fixture.orchId;
  exports.state.selectedId = fixture.orchId;
  exports.state.agents = fixture.agents;
  exports.state.feed = fixture.feed;
  exports.state.quotaGuard = fixture.quotaGuard;

  exports.renderStudioView();
  const studioHtml = elements.get('studio-view').innerHTML;
  assert.match(studioHtml, /aria-pressed="true"/);
  assert.match(studioHtml, /aria-pressed="false"/);
  assert.match(studioHtml, /class="btn-toggle-swarm-expand"\s+aria-expanded="false"\s+aria-controls="floor-desks-\d+"/);

  exports.state.showAllSwarmInStudio = true;
  exports.renderStudioView();
  assert.match(elements.get('studio-view').innerHTML, /class="btn-toggle-swarm-expand"\s+aria-expanded="true"\s+aria-controls="floor-desks-\d+"/);

  exports.renderMapView();
  const mapHtml = elements.get('map-view').innerHTML;
  assert.match(mapHtml, /aria-pressed="true"/);
  assert.match(mapHtml, /aria-pressed="false"/);
  assert.match(mapHtml, /<h2 class="sr-only">/);
  assert.match(mapHtml, /<h3 class="muted"/);

  exports.renderFeed();
  assert.match(elements.get('live-feed').innerHTML, /aria-pressed="true"/);
});

// --- PR #14: Localized text labels & warning cues for color-only indicators ---
test('stateKindLabel maps state kinds and unknown values in EN and TR modes', () => {
  const { exports } = loadWebviewRuntime();

  exports.state.lang = 'en';
  assert.equal(exports.stateKindLabel('exec'), 'Code / Test');
  assert.equal(exports.stateKindLabel('plan'), 'Plan / Review');
  assert.equal(exports.stateKindLabel('handoff'), 'Handed off');
  assert.equal(exports.stateKindLabel('idle'), 'Idle');
  assert.equal(exports.stateKindLabel('unknown'), 'Idle');
  assert.equal(exports.stateKindLabel(undefined), 'Idle');

  exports.state.lang = 'tr';
  assert.equal(exports.stateKindLabel('exec'), 'Kod / Test');
  assert.equal(exports.stateKindLabel('plan'), 'Plan / İnceleme');
  assert.equal(exports.stateKindLabel('handoff'), 'Devretti');
  assert.equal(exports.stateKindLabel('idle'), 'Boşta');
  assert.equal(exports.stateKindLabel('unknown'), 'Boşta');
  assert.equal(exports.stateKindLabel(null), 'Boşta');
});

test('renderFeed displays localized status pills, aria-hidden dots, and escapes untrusted humanStatus', () => {
  const expectedByLang = {
    en: { exec: 'Code / Test', plan: 'Plan / Review', handoff: 'Handed off', idle: 'Idle' },
    tr: { exec: 'Kod / Test', plan: 'Plan / İnceleme', handoff: 'Devretti', idle: 'Boşta' },
  };

  for (const lang of ['en', 'tr']) {
    const { exports, elements } = loadWebviewRuntime();
    exports.state.lang = lang;
    exports.state.agents = [
      { id: 'a-plan', name: 'Argon', category: 'orchestrator', status: 'active' },
      { id: 'a-exec', name: 'Hydrogen', category: 'swarm', status: 'active' },
      { id: 'a-handoff', name: 'Neon', category: 'swarm', status: 'active' },
      { id: 'a-idle', name: 'Lounge', category: 'swarm', status: 'idle' },
      { id: 'a-custom', name: 'Custom', category: 'cli', status: 'active' },
    ];
    exports.state.feed = [
      { time: '14:52:27', agentId: 'a-plan', agentName: 'Argon', stateKind: 'plan', summary: 'Planning', tech: 'read_file' },
      { time: '14:52:25', agentId: 'a-exec', agentName: 'Hydrogen', stateKind: 'exec', summary: 'Coding', tech: 'edit_file' },
      { time: '14:52:20', agentId: 'a-handoff', agentName: 'Neon', stateKind: 'handoff', summary: 'Delegated', tech: 'handoff' },
      { time: '14:52:15', agentId: 'a-idle', agentName: 'Lounge', stateKind: 'mystery', summary: 'Waiting', tech: '' },
      { time: '14:52:10', agentId: 'a-custom', agentName: 'Custom', stateKind: 'exec', humanStatus: `Patching ${CANARY}`, summary: 'Fixing', tech: 'apply_patch' },
    ];

    exports.renderFeed();
    const feedHtml = elements.get('live-feed').innerHTML;

    assertNoRawInjection(feedHtml, `[${lang}] renderFeed humanStatus`);
    assert.ok(feedHtml.includes('class="status-pill"'));
    assert.ok(feedHtml.includes('<span class="dot" aria-hidden="true"'));
    assert.ok(feedHtml.includes(expectedByLang[lang].plan));
    assert.ok(feedHtml.includes(expectedByLang[lang].exec));
    assert.ok(feedHtml.includes(expectedByLang[lang].handoff));
    assert.ok(feedHtml.includes(expectedByLang[lang].idle));
    assert.ok(feedHtml.includes('Patching &lt;span data-xss-canary=&quot;1&quot;&gt;x&lt;/span&gt;'));
  }
});

test('renderHeader sets #ctx-pill severity text and data-level across thresholds in EN and TR modes', () => {
  const cases = [
    { pct: 69, level: 'normal', en: 'Ctx 69%', tr: 'Ctx 69%', color: 'var(--primary)', border: 'var(--border-interactive)' },
    { pct: 70, level: 'warn', en: '⚠ Ctx 70% · Warn', tr: '⚠ Ctx 70% · Uyarı', color: 'var(--warning)', border: 'var(--warning)' },
    { pct: 84, level: 'warn', en: '⚠ Ctx 84% · Warn', tr: '⚠ Ctx 84% · Uyarı', color: 'var(--warning)', border: 'var(--warning)' },
    { pct: 85, level: 'crit', en: '⚠ Ctx 85% · Crit', tr: '⚠ Ctx 85% · Kritik', color: 'var(--error)', border: 'var(--error)' },
  ];

  for (const lang of ['en', 'tr']) {
    const { exports, elements } = loadWebviewRuntime();
    exports.state.lang = lang;

    for (const c of cases) {
      exports.state.agents = [{
        id: 'orch-1',
        name: 'Argon',
        category: 'orchestrator',
        status: 'active',
        contextWindow: { used: 100000, limit: 1000000, percent: c.pct },
      }];
      exports.state.selectedId = 'orch-1';

      exports.renderHeader();
      const pill = elements.get('ctx-pill');
      assert.equal(pill.textContent, c[lang]);
      assert.equal(pill.dataset.level, c.level);
      assert.equal(pill.style.color, c.color);
      assert.equal(pill.style.borderColor, c.border);
      assert.equal(pill.classList.contains('hidden'), false);
    }

    exports.state.agents = [{ id: 'orch-1', name: 'Argon', category: 'orchestrator', status: 'active' }];
    exports.renderHeader();
    const pill = elements.get('ctx-pill');
    assert.equal(pill.classList.contains('hidden'), true);
    assert.equal(pill.dataset.level, undefined);
  }
});

test('renderContextView adds low-cache warning cue below 35% and guards non-finite rates in EN and TR modes', () => {
  const cases = [
    { rate: 31.4, low: true },
    { rate: 34.9, low: true },
    { rate: 35, low: false },
    { rate: 80, low: false },
    { rate: null, low: false },
    { rate: undefined, low: false },
  ];

  for (const lang of ['en', 'tr']) {
    const lowWord = lang === 'tr' ? 'Düşük' : 'Low';
    const { exports, elements } = loadWebviewRuntime();
    exports.state.lang = lang;

    for (const c of cases) {
      exports.state.agents = [{
        id: 'orch-1',
        name: 'Argon · Lead',
        modelBadge: 'Gemini 4 Argon',
        category: 'orchestrator',
        status: 'active',
        contextWindow: {
          used: 755000,
          limit: 1000000,
          percent: 75.5,
          lastInput: 4120,
          lastCacheRead: 173100,
          lastOutput: 1180,
          cacheHitRate: 97.7,
          swapCount: 2,
          lastSwap: {
            from: 'gemini-4-neon-medium',
            to: 'gemini-4-neon-high',
            kind: 'thinking-tier-shift',
            cacheHitRate: c.rate,
            time: '14:49:12',
          },
          totalTurns: 12,
          timeline: [],
          topSpikes: [],
        },
      }];
      exports.state.selectedId = 'orch-1';

      exports.renderContextView();
      const ctxHtml = elements.get('context-view').innerHTML;
      const swapStripMatch = ctxHtml.match(/<div class="ctx-swap-strip">[\s\S]*?<\/div>\s*<\/div>/);
      assert.ok(swapStripMatch, `[${lang}] rate=${c.rate}: expected .ctx-swap-strip`);
      const stripHtml = swapStripMatch[0];

      if (c.low) {
        assert.ok(stripHtml.includes('<span aria-hidden="true">⚠ </span>'));
        assert.ok(stripHtml.includes(`(${lowWord})`));
        assert.ok(stripHtml.includes('color:var(--warning)'));
      } else {
        assert.ok(!stripHtml.includes('<span aria-hidden="true">⚠ </span>'));
        assert.ok(!stripHtml.includes(`(${lowWord})`));
        assert.ok(stripHtml.includes('color:var(--muted-foreground)'));
      }
    }
  }
});

// --- PR #7: Centralized live announcer with transition deduplication ---
function createFakeTimers() {
  let now = 0;
  let nextId = 1;
  const tasks = new Map();

  function setTimeoutFn(fn, delay = 0) {
    const id = nextId++;
    tasks.set(id, { id, fn, time: now + Math.max(0, Number(delay) || 0) });
    return id;
  }

  function clearTimeoutFn(id) {
    tasks.delete(id);
  }

  function advance(ms) {
    const target = now + ms;
    while (true) {
      let nextTask = null;
      for (const task of tasks.values()) {
        if (task.time <= target && (!nextTask || task.time < nextTask.time || (task.time === nextTask.time && task.id < nextTask.id))) {
          nextTask = task;
        }
      }
      if (!nextTask) break;
      tasks.delete(nextTask.id);
      now = nextTask.time;
      nextTask.fn();
    }
    now = target;
  }

  return { setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn, advance };
}

function loadInteractiveRuntime({ fetchImpl, lang = 'en' } = {}) {
  const scriptMatches = [...HTML_SRC.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const scriptBody = scriptMatches[0][1];
  const hook = `
      globalThis.__testExports = {
        state,
        announcementState,
        announceStatus,
        pollLiveState,
        renderAll,
        renderStudioView,
        renderMapView,
        renderFeed,
        renderQuotaGuardCard,
        renderContextView,
        loadDemoMode,
        setLang,
        t,
      };
    })();
  `;
  const instrumented = scriptBody.replace(/\}\)\(\);\s*$/, hook);

  const elements = new Map();
  const textWrites = new Map();
  const trackText = (el, id) => {
    let val = '';
    textWrites.set(id, []);
    Object.defineProperty(el, 'textContent', {
      get: () => val,
      set: (next) => {
        val = String(next ?? '');
        textWrites.get(id).push(val);
      },
      enumerable: true,
      configurable: true,
    });
  };

  const getEl = (id) => {
    if (!elements.has(id)) {
      const el = createMockElement(id);
      if (id === 'sr-status-announcer' || id === 'sr-alert-announcer') {
        trackText(el, id);
      }
      elements.set(id, el);
    }
    return elements.get(id);
  };

  const filterButtons = ['all', 'orchestrator', 'swarm', 'cli', 'idle'].map((filter) => {
    const btn = createMockElement(`filter-${filter}`);
    btn.dataset.filter = filter;
    return btn;
  });

  const rootAttributes = {};
  const document = {
    documentElement: {
      lang,
      attributes: rootAttributes,
      setAttribute: (k, v) => { rootAttributes[k] = String(v); },
      getAttribute: (k) => (k in rootAttributes ? rootAttributes[k] : null),
    },
    activeElement: null,
    body: {
      children: [],
      appendChild(node) { this.children.push(node); return node; },
    },
    getElementById: getEl,
    createElement: () => createMockElement(),
    querySelectorAll: (selector) => (selector === '.filter-tab' ? filterButtons : []),
    addEventListener: () => {},
  };

  const timers = createFakeTimers();
  const context = {
    document,
    window: {
      location: { search: '' },
      innerWidth: 800,
      addEventListener: () => {},
      matchMedia: () => ({ matches: false }),
    },
    navigator: { language: lang === 'tr' ? 'tr-TR' : 'en-US' },
    localStorage: { getItem: () => null, setItem: () => {} },
    URLSearchParams,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: fetchImpl || (async () => ({ ok: false })),
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    isNaN,
  };
  context.globalThis = context;

  vm.runInNewContext(instrumented, context);
  return { exports: context.__testExports, elements, filterButtons, timers, textWrites };
}

function makeAgentWithContext(percent) {
  return {
    id: 'orch-1',
    name: 'Argon · Lead',
    modelBadge: 'Gemini 4',
    role: 'Orchestrator',
    provider: 'antigravity',
    providerLabel: 'Antigravity',
    category: 'orchestrator',
    status: 'active',
    stateKind: 'plan',
    humanStatus: 'Planning',
    humanSummary: 'Working',
    tool: 'read_file',
    target: 'index.html',
    thinking: 'Checking',
    tokens: 50000,
    elapsedSec: 12,
    shirtColor: '#8b5cf6',
    parentId: null,
    parentName: null,
    propType: 'board',
    history: [],
    contextWindow: {
      used: Math.round(percent * 10000),
      limit: 1000000,
      percent,
      lastInput: 1000,
      lastCacheRead: 40000,
      lastOutput: 500,
      cacheHitRate: 95,
      swapCount: 0,
      totalTurns: 5,
      timeline: [
        { step: 1, time: '10:00:00', used: 100000 },
        { step: 2, time: '10:01:00', used: Math.round(percent * 10000) },
      ],
      topSpikes: [],
    },
  };
}

test('index.html pre-mounts visually-hidden polite and assertive live regions', () => {
  assert.match(HTML_SRC, /\.sr-only\s*\{[^}]*position:\s*absolute[^}]*clip:\s*rect\(0,\s*0,\s*0,\s*0\)/s);
  assert.match(HTML_SRC, /<div\s+id="sr-status-announcer"\s+class="sr-only"\s+role="status"\s+aria-live="polite"\s+aria-atomic="true"><\/div>/);
  assert.match(HTML_SRC, /<div\s+id="sr-alert-announcer"\s+class="sr-only"\s+role="alert"\s+aria-live="assertive"\s+aria-atomic="true"><\/div>/);
});

test('banners and empty states expose semantic status/alert roles with aria-live="off"', () => {
  const { exports, elements } = loadInteractiveRuntime();
  exports.state.agents = [];
  exports.state.feed = [];

  exports.renderStudioView();
  assert.match(elements.get('studio-view').innerHTML, /role="status"\s+aria-live="off"/);

  exports.renderMapView();
  assert.match(elements.get('map-view').innerHTML, /role="status"\s+aria-live="off"/);

  exports.renderFeed();
  assert.match(elements.get('live-feed').innerHTML, /role="status"\s+aria-live="off"/);

  exports.state.quotaGuard = { installed: true, hasStats: false, enabled: true, observeOnly: false, stats: null };
  assert.match(exports.renderQuotaGuardCard(exports.t()), /role="status"\s+aria-live="off"/);

  exports.renderContextView();
  assert.match(elements.get('context-view').innerHTML, /role="status"\s+aria-live="off"/);

  exports.state.agents = [makeAgentWithContext(74)];
  exports.state.selectedId = 'orch-1';
  exports.renderContextView();
  assert.match(elements.get('context-view').innerHTML, /role="status"\s+aria-live="off"[^>]*>⚠ High context usage/);

  exports.state.agents = [makeAgentWithContext(88)];
  exports.renderContextView();
  assert.match(elements.get('context-view').innerHTML, /role="alert"\s+aria-live="off"[^>]*>⚠ Near context limit/);
});

test('compaction alerts suppress initial hydration, deduplicate 1.8s polling, bypass polite debounce on critical, and reset below 70%', async () => {
  let payload = { etag: 'v1', leadOrchId: 'orch-1', agents: [makeAgentWithContext(72)], feed: [] };
  const { exports, elements, timers, textWrites } = loadInteractiveRuntime({
    fetchImpl: async () => ({ ok: true, json: async () => payload }),
  });

  await new Promise((resolve) => setImmediate(resolve));
  timers.advance(500);
  assert.equal(exports.announcementState.hasHydrated, true);
  assert.equal(exports.announcementState.lastCompactionTier, 'warn');
  assert.deepEqual(textWrites.get('sr-status-announcer'), []);
  assert.deepEqual(textWrites.get('sr-alert-announcer'), []);

  payload = { etag: 'v2', leadOrchId: 'orch-1', agents: [makeAgentWithContext(78)], feed: [] };
  await exports.pollLiveState(false);
  timers.advance(500);
  assert.deepEqual(textWrites.get('sr-status-announcer'), []);
  assert.deepEqual(textWrites.get('sr-alert-announcer'), []);

  payload = { unchanged: true };
  await exports.pollLiveState(false);
  timers.advance(500);
  assert.deepEqual(textWrites.get('sr-status-announcer'), []);
  assert.deepEqual(textWrites.get('sr-alert-announcer'), []);

  exports.state.view = 'studio';
  payload = { etag: 'v3', leadOrchId: 'orch-1', agents: [makeAgentWithContext(86)], feed: [] };
  await exports.pollLiveState(false);
  timers.advance(60);
  assert.equal(elements.get('sr-alert-announcer').textContent, exports.t().ctxCompactCrit);
  assert.deepEqual(textWrites.get('sr-alert-announcer'), ['', exports.t().ctxCompactCrit]);

  payload = { etag: 'v4', leadOrchId: 'orch-1', agents: [makeAgentWithContext(92)], feed: [] };
  await exports.pollLiveState(false);
  timers.advance(500);
  assert.deepEqual(textWrites.get('sr-alert-announcer'), ['', exports.t().ctxCompactCrit]);

  payload = { etag: 'v5', leadOrchId: 'orch-1', agents: [makeAgentWithContext(30)], feed: [] };
  await exports.pollLiveState(false);
  timers.advance(500);
  assert.equal(exports.announcementState.lastCompactionTier, 'normal');
  assert.deepEqual(textWrites.get('sr-status-announcer'), []);

  exports.state.view = 'map';
  payload = { etag: 'v6', leadOrchId: 'orch-1', agents: [makeAgentWithContext(71)], feed: [] };
  await exports.pollLiveState(false);
  timers.advance(200);
  assert.equal(elements.get('sr-status-announcer').textContent, '');
  timers.advance(120);
  assert.equal(elements.get('sr-status-announcer').textContent, exports.t().ctxCompactWarn);
});

test('filter clicks debounce rapid polite updates and announce counts or empty states in EN and TR', () => {
  for (const lang of ['en', 'tr']) {
    const { exports, elements, filterButtons, timers, textWrites } = loadInteractiveRuntime({ lang });
    exports.loadDemoMode();
    const d = exports.t();

    const byFilter = Object.fromEntries(filterButtons.map((b) => [b.dataset.filter, b]));
    byFilter.orchestrator.dispatchEvent('click');
    timers.advance(50);
    byFilter.swarm.dispatchEvent('click');
    timers.advance(50);
    byFilter.idle.dispatchEvent('click');
    timers.advance(350);

    assert.equal(elements.get('sr-status-announcer').textContent, d.srFilterEmpty(d.fIdle, d.noAgentsFilter));
    assert.deepEqual(textWrites.get('sr-status-announcer'), ['', d.srFilterEmpty(d.fIdle, d.noAgentsFilter)]);

    byFilter.cli.dispatchEvent('click');
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.srFilterSummary(d.fCli, 4));
  }
});

test('control buttons announce localized polite confirmations and re-announce repeated refresh clicks', async () => {
  for (const lang of ['en', 'tr']) {
    const { exports, elements, timers, textWrites } = loadInteractiveRuntime({ lang });
    const d = exports.t();

    elements.get('cmd-toggle-source').dispatchEvent('click');
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.demoActive);

    elements.get('cmd-swarm').dispatchEvent('click');
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.srSwarmAdded(6, 7));

    elements.get('cmd-swarm').dispatchEvent('click');
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.srSwarmRemoved(1));

    elements.get('btn-scope-all').dispatchEvent('click');
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.srScopeAll);

    elements.get('btn-scope-current').dispatchEvent('click');
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.srScopeCurrent);

    textWrites.get('sr-status-announcer').length = 0;
    elements.get('cmd-refresh-now').dispatchEvent('click');
    timers.advance(350);
    elements.get('cmd-refresh-now').dispatchEvent('click');
    timers.advance(350);
    assert.deepEqual(textWrites.get('sr-status-announcer'), ['', d.srRefreshed, '', d.srRefreshed]);

    elements.get('cmd-toggle-source').dispatchEvent('click');
    await Promise.resolve();
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.liveConnected);
  }
});
