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
        stateKindLabel,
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
    assert.ok(feedHtml.includes('class="status-pill"'), `[${lang}] feed rows should render .status-pill`);
    assert.ok(feedHtml.includes('<span class="dot" aria-hidden="true"'), `[${lang}] feed dots should be aria-hidden`);
    assert.ok(feedHtml.includes(expectedByLang[lang].plan), `[${lang}] should show localized plan label`);
    assert.ok(feedHtml.includes(expectedByLang[lang].exec), `[${lang}] should show localized exec label`);
    assert.ok(feedHtml.includes(expectedByLang[lang].handoff), `[${lang}] should show localized handoff label`);
    assert.ok(feedHtml.includes(expectedByLang[lang].idle), `[${lang}] unknown stateKind should fall back to idle label`);
    assert.ok(feedHtml.includes('Patching &lt;span data-xss-canary=&quot;1&quot;&gt;x&lt;/span&gt;'), `[${lang}] untrusted humanStatus should be escaped`);
  }
});

test('renderHeader sets #ctx-pill severity text and data-level across thresholds in EN and TR modes', () => {
  const cases = [
    { pct: 69, level: 'normal', en: 'Ctx 69%', tr: 'Ctx 69%', color: 'var(--primary)', border: 'var(--card-border)' },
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
      assert.equal(pill.textContent, c[lang], `[${lang}] pct=${c.pct} textContent`);
      assert.equal(pill.dataset.level, c.level, `[${lang}] pct=${c.pct} data-level`);
      assert.equal(pill.style.color, c.color, `[${lang}] pct=${c.pct} color`);
      assert.equal(pill.style.borderColor, c.border, `[${lang}] pct=${c.pct} borderColor`);
      assert.equal(pill.classList.contains('hidden'), false);
    }

    // Hidden when no context window telemetry is available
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
        assert.ok(stripHtml.includes('<span aria-hidden="true">⚠ </span>'), `[${lang}] rate=${c.rate}: expected aria-hidden warning symbol`);
        assert.ok(stripHtml.includes(`(${lowWord})`), `[${lang}] rate=${c.rate}: expected (${lowWord}) label`);
        assert.ok(stripHtml.includes('color:var(--warning)'), `[${lang}] rate=${c.rate}: expected warning color`);
      } else {
        assert.ok(!stripHtml.includes('<span aria-hidden="true">⚠ </span>'), `[${lang}] rate=${c.rate}: should not show warning symbol`);
        assert.ok(!stripHtml.includes(`(${lowWord})`), `[${lang}] rate=${c.rate}: should not show (${lowWord}) label`);
        assert.ok(stripHtml.includes('color:var(--muted-foreground)'), `[${lang}] rate=${c.rate}: expected muted color`);
      }
    }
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
