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
    setAttribute: (k, v) => { el.attributes[k] = String(v); },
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

function loadWebviewRuntime() {
  const scriptMatches = [...HTML_SRC.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scriptMatches.length, 1, 'Expected a single inline <script> block in index.html');
  const scriptBody = scriptMatches[0][1];

  const hook = `
      globalThis.__testExports = {
        state,
        escapeHtml,
        safeCssColor,
        buildPixelWorkstationSVG,
        buildTimelineChartSVG,
        renderWorkstationButton,
        renderStudioView,
        renderMapView,
        renderInspector,
        renderFeed,
        renderQuotaGuardCard,
        renderContextView,
        renderAll,
        showTooltip,
        elTooltip,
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
  const document = {
    documentElement: { lang: 'en' },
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
  };

  const context = {
    document,
    window: {
      location: { search: '' },
      innerWidth: 800,
      addEventListener: () => {},
    },
    navigator: { language: 'en-US' },
    localStorage: { getItem: () => null, setItem: () => {} },
    URLSearchParams,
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
  return { exports: context.__testExports, elements };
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

  const document = {
    documentElement: { lang },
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
  return {
    exports: context.__testExports,
    elements,
    filterButtons,
    timers,
    textWrites,
  };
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
  assert.match(
    HTML_SRC,
    /<div\s+id="sr-status-announcer"\s+class="sr-only"\s+role="status"\s+aria-live="polite"\s+aria-atomic="true"><\/div>/
  );
  assert.match(
    HTML_SRC,
    /<div\s+id="sr-alert-announcer"\s+class="sr-only"\s+role="alert"\s+aria-live="assertive"\s+aria-atomic="true"><\/div>/
  );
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
  const qgHtml = exports.renderQuotaGuardCard(exports.t());
  assert.match(qgHtml, /role="status"\s+aria-live="off"/);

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

  // Wait for initial hydration pollLiveState(true) triggered on script load
  await new Promise((resolve) => setImmediate(resolve));
  timers.advance(500);
  assert.equal(exports.announcementState.hasHydrated, true);
  assert.equal(exports.announcementState.lastCompactionTier, 'warn');
  assert.deepEqual(textWrites.get('sr-status-announcer'), [], 'Initial hydration must not announce');
  assert.deepEqual(textWrites.get('sr-alert-announcer'), [], 'Initial hydration must not announce');

  // Same tier on subsequent 1.8s poll ticks produces zero announcements
  payload = { etag: 'v2', leadOrchId: 'orch-1', agents: [makeAgentWithContext(78)], feed: [] };
  await exports.pollLiveState(false);
  timers.advance(500);
  assert.deepEqual(textWrites.get('sr-status-announcer'), []);
  assert.deepEqual(textWrites.get('sr-alert-announcer'), []);

  // Unchanged response produces zero announcements
  payload = { unchanged: true };
  await exports.pollLiveState(false);
  timers.advance(500);
  assert.deepEqual(textWrites.get('sr-status-announcer'), []);
  assert.deepEqual(textWrites.get('sr-alert-announcer'), []);

  // Escalate to >=85% while on Studio view (#context-view hidden): assertive alert bypasses 250ms polite debounce
  exports.state.view = 'studio';
  payload = { etag: 'v3', leadOrchId: 'orch-1', agents: [makeAgentWithContext(86)], feed: [] };
  await exports.pollLiveState(false);
  timers.advance(60);
  assert.equal(elements.get('sr-alert-announcer').textContent, exports.t().ctxCompactCrit);
  assert.deepEqual(textWrites.get('sr-alert-announcer'), ['', exports.t().ctxCompactCrit]);

  // Repeated poll at >=85% produces zero duplicate assertive announcements
  payload = { etag: 'v4', leadOrchId: 'orch-1', agents: [makeAgentWithContext(92)], feed: [] };
  await exports.pollLiveState(false);
  timers.advance(500);
  assert.deepEqual(textWrites.get('sr-alert-announcer'), ['', exports.t().ctxCompactCrit]);

  // Dropping below 70% after /compact resets tracking silently
  payload = { etag: 'v5', leadOrchId: 'orch-1', agents: [makeAgentWithContext(30)], feed: [] };
  await exports.pollLiveState(false);
  timers.advance(500);
  assert.equal(exports.announcementState.lastCompactionTier, 'normal');
  assert.deepEqual(textWrites.get('sr-status-announcer'), []);

  // Crossing 70% again from Map view triggers one polite warning announcement
  exports.state.view = 'map';
  payload = { etag: 'v6', leadOrchId: 'orch-1', agents: [makeAgentWithContext(71)], feed: [] };
  await exports.pollLiveState(false);
  timers.advance(200);
  assert.equal(elements.get('sr-status-announcer').textContent, '', 'Polite update should still be debounced at 200ms');
  timers.advance(120);
  assert.equal(elements.get('sr-status-announcer').textContent, exports.t().ctxCompactWarn);
});

test('filter clicks debounce rapid polite updates and announce counts or empty states in EN and TR', () => {
  for (const lang of ['en', 'tr']) {
    const { exports, elements, filterButtons, timers, textWrites } = loadInteractiveRuntime({ lang });
    exports.loadDemoMode();
    const d = exports.t();

    const byFilter = Object.fromEntries(filterButtons.map((b) => [b.dataset.filter, b]));

    // Rapid filter clicking should settle to only the last clicked filter ('idle', which has 0 agents in demo)
    byFilter.orchestrator.dispatchEvent('click');
    timers.advance(50);
    byFilter.swarm.dispatchEvent('click');
    timers.advance(50);
    byFilter.idle.dispatchEvent('click');
    timers.advance(350);

    assert.equal(
      elements.get('sr-status-announcer').textContent,
      d.srFilterEmpty(d.fIdle, d.noAgentsFilter)
    );
    assert.deepEqual(
      textWrites.get('sr-status-announcer'),
      ['', d.srFilterEmpty(d.fIdle, d.noAgentsFilter)],
      `[${lang}] rapid clicks should only commit final settled filter`
    );

    // Clicking a populated filter announces matched count
    byFilter.cli.dispatchEvent('click');
    timers.advance(350);
    assert.equal(
      elements.get('sr-status-announcer').textContent,
      d.srFilterSummary(d.fCli, 4)
    );
  }
});

test('control buttons announce localized polite confirmations and re-announce repeated refresh clicks', async () => {
  for (const lang of ['en', 'tr']) {
    const { exports, elements, timers, textWrites } = loadInteractiveRuntime({ lang });
    const d = exports.t();

    // Toggle Live -> Demo
    elements.get('cmd-toggle-source').dispatchEvent('click');
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.demoActive);

    // Add +6 Swarm Workers
    elements.get('cmd-swarm').dispatchEvent('click');
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.srSwarmAdded(6, 7));

    // Close Extra Swarm
    elements.get('cmd-swarm').dispatchEvent('click');
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.srSwarmRemoved(1));

    // Scope switch to All and back to Current
    elements.get('btn-scope-all').dispatchEvent('click');
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.srScopeAll);

    elements.get('btn-scope-current').dispatchEvent('click');
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.srScopeCurrent);

    // Repeated identical Refresh Now clicks clear then re-populate text
    textWrites.get('sr-status-announcer').length = 0;
    elements.get('cmd-refresh-now').dispatchEvent('click');
    timers.advance(350);
    elements.get('cmd-refresh-now').dispatchEvent('click');
    timers.advance(350);
    assert.deepEqual(textWrites.get('sr-status-announcer'), ['', d.srRefreshed, '', d.srRefreshed]);

    // Toggle Demo -> Live
    elements.get('cmd-toggle-source').dispatchEvent('click');
    await Promise.resolve();
    timers.advance(350);
    assert.equal(elements.get('sr-status-announcer').textContent, d.liveConnected);
  }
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
