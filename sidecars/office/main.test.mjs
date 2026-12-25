import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as realFs from 'node:fs';
import {
  appendFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync as RealDatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MAIN_URL = pathToFileURL(join(__dirname, 'main.mjs')).href;

const ioCounts = {
  openSync: 0,
  openSyncPaths: [],
  readFileSync: 0,
  readFileSyncPaths: [],
  dbOpen: 0,
};

function resetIoCounts() {
  ioCounts.openSync = 0;
  ioCounts.openSyncPaths = [];
  ioCounts.readFileSync = 0;
  ioCounts.readFileSyncPaths = [];
  ioCounts.dbOpen = 0;
}

const registeredHandlers = new Map();

globalThis.__agyMainTestMock = {
  realFs,
  RealDatabaseSync,
  ioCounts,
  lastApp: null,
  registerApp(appInstance) {
    this.lastApp = appInstance;
  },
  registerApi(path, fn) {
    registeredHandlers.set(path, fn);
  },
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'sidecar_sdk') {
      return { url: 'test-mock://sidecar_sdk', shortCircuit: true };
    }
    if (specifier === 'node:fs' && context.parentURL?.includes('sidecars/office/main.mjs')) {
      return { url: 'test-mock://fs', shortCircuit: true };
    }
    if (specifier === 'node:sqlite' && context.parentURL?.includes('sidecars/office/main.mjs')) {
      return { url: 'test-mock://sqlite', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'test-mock://sidecar_sdk') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export class SidecarApp {
            constructor() {
              this.config = {};
              this.routes = new Map();
              this.pages = new Map();
              globalThis.__agyMainTestMock.registerApp(this);
            }
            page(path, handler) {
              this.pages.set(path, handler);
            }
            api(path, fn, method = 'GET') {
              this.routes.set(path, { handler: fn, method });
              globalThis.__agyMainTestMock.registerApi(path, fn);
            }
            run() {
              this.started = true;
            }
          }
        `,
      };
    }
    if (url === 'test-mock://fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const fs = globalThis.__agyMainTestMock.realFs;
          const counts = globalThis.__agyMainTestMock.ioCounts;
          export const closeSync = fs.closeSync;
          export const existsSync = fs.existsSync;
          export const readSync = fs.readSync;
          export const readdirSync = fs.readdirSync;
          export const realpathSync = fs.realpathSync;
          export const statSync = fs.statSync;
          export function openSync(p, ...rest) {
            counts.openSync++;
            counts.openSyncPaths.push(String(p));
            return fs.openSync(p, ...rest);
          }
          export function readFileSync(p, ...rest) {
            counts.readFileSync++;
            counts.readFileSyncPaths.push(String(p));
            return fs.readFileSync(p, ...rest);
          }
        `,
      };
    }
    if (url === 'test-mock://sqlite') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const RealDB = globalThis.__agyMainTestMock.RealDatabaseSync;
          const counts = globalThis.__agyMainTestMock.ioCounts;
          export class DatabaseSync extends RealDB {
            constructor(...args) {
              counts.dbOpen++;
              super(...args);
            }
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});

let importNonce = 0;

async function loadMainWithHome(homeDir) {
  const prevHome = process.env.HOME;
  const prevXdg = process.env.XDG_DATA_HOME;
  const prevLocal = process.env.LOCALAPPDATA;
  const prevDsh = process.env.DSH_HOME;

  process.env.HOME = homeDir;
  process.env.XDG_DATA_HOME = join(homeDir, '.local', 'share');
  process.env.LOCALAPPDATA = join(homeDir, '.local', 'share');
  delete process.env.DSH_HOME;

  try {
    registeredHandlers.clear();
    const mod = await import(`${MAIN_URL}?t=${++importNonce}`);
    return {
      ...mod,
      apiState: registeredHandlers.get('/api/state'),
      mockApp: globalThis.__agyMainTestMock.lastApp,
    };
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevXdg === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = prevXdg;
    if (prevLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = prevLocal;
    if (prevDsh === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevDsh;
  }
}

function stripTimestamp(snap) {
  const { timestamp, ...rest } = snap;
  return rest;
}

function setMtime(filePath, ms) {
  const sec = ms / 1000;
  utimesSync(filePath, sec, sec);
}

function createRichFixture(nowMs) {
  const root = mkdtempSync(join(tmpdir(), 'agy-main-test-'));
  const brainDir = join(root, '.gemini', 'antigravity', 'brain');

  const mainId = '11111111-1111-4111-8111-000000000001';
  const childId = '11111111-1111-4111-8111-000000000002';
  const extraIds = [];
  for (let i = 3; i <= 14; i++) {
    extraIds.push(`11111111-1111-4111-8111-${String(i).padStart(12, '0')}`);
  }

  const writeTranscript = (id, lines, mtimeMs) => {
    const dir = join(brainDir, id, '.system_generated', 'logs');
    mkdirSync(dir, { recursive: true });
    const filePath = join(dir, 'transcript.jsonl');
    writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
    setMtime(filePath, mtimeMs);
    return filePath;
  };

  const mainLog = writeTranscript(mainId, [
    {
      type: 'USER_INPUT',
      created_at: new Date(nowMs - 60_000).toISOString(),
      content: '<USER_REQUEST>Build caching layer</USER_REQUEST>',
      model: 'gemini-4-argon-orchestrator',
    },
    {
      type: 'PLANNER_RESPONSE',
      step_index: 1,
      created_at: new Date(nowMs - 50_000).toISOString(),
      model: 'gemini-4-argon-orchestrator',
      input_tokens: 1000,
      cache_read_tokens: 4000,
      output_tokens: 200,
      tool_calls: [
        { name: 'invoke_subagent', args: { Role: 'Reviewer', TypeName: 'subagent' } },
        { name: 'run_command', args: { CommandLine: 'cd /app/proj && codex exec "check" && copilot -p "review" && claude "fix" && opencode && deepseek' } },
      ],
    },
    {
      type: 'GENERIC',
      created_at: new Date(nowMs - 45_000).toISOString(),
      content: JSON.stringify({ conversationId: childId }),
    },
  ], nowMs - 20_000);

  const childLog = writeTranscript(childId, [
    {
      type: 'USER_INPUT',
      created_at: new Date(nowMs - 44_000).toISOString(),
      content: '<USER_REQUEST>Review PR</USER_REQUEST>',
      model: 'gemini-4-hydrogen',
    },
    {
      type: 'PLANNER_RESPONSE',
      step_index: 1,
      created_at: new Date(nowMs - 30_000).toISOString(),
      model: 'gemini-4-hydrogen',
      input_tokens: 500,
      cache_read_tokens: 1500,
      output_tokens: 100,
      tool_calls: [{ name: 'read_file', args: { Path: '/app/proj/main.mjs' } }],
    },
  ], nowMs - 30_000);

  const extraLogs = extraIds.map((id, idx) => writeTranscript(id, [
    {
      type: 'USER_INPUT',
      created_at: new Date(nowMs - (idx + 2) * 60_000).toISOString(),
      content: `<USER_REQUEST>Historical task ${idx}</USER_REQUEST>`,
      model: 'gemini-4-hydrogen',
    },
  ], nowMs - (idx + 2) * 60_000));

  // Codex CLI
  const codexDir = join(root, '.codex', 'sessions', '2026', '12', '25');
  mkdirSync(codexDir, { recursive: true });
  const codexLog = join(codexDir, 'rollout-001.jsonl');
  writeFileSync(codexLog, [
    JSON.stringify({ timestamp: new Date(nowMs - 48_000).toISOString(), type: 'session_meta', payload: { session_id: 'codex-aaa111', cwd: '/app/proj' } }),
    JSON.stringify({ timestamp: new Date(nowMs - 40_000).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 2500 } } } }),
    JSON.stringify({ timestamp: new Date(nowMs - 35_000).toISOString(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'Audit cache' }] } }),
  ].join('\n') + '\n');
  setMtime(codexLog, nowMs - 35_000);

  // Copilot CLI
  const copilotDir = join(root, '.copilot', 'session-state', 'aaaaaaaa-1111-2222-3333-444444444444');
  mkdirSync(copilotDir, { recursive: true });
  const copilotLog = join(copilotDir, 'events.jsonl');
  writeFileSync(copilotLog, [
    JSON.stringify({ timestamp: new Date(nowMs - 47_000).toISOString(), type: 'session.start', data: { context: { cwd: '/app/proj' } } }),
    JSON.stringify({ timestamp: new Date(nowMs - 40_000).toISOString(), type: 'user.message', data: { content: 'Inspect diff' } }),
  ].join('\n') + '\n');
  setMtime(copilotLog, nowMs - 40_000);

  // Claude Code CLI
  const claudeDir = join(root, '.claude', 'projects', 'app-proj');
  mkdirSync(claudeDir, { recursive: true });
  const claudeLog = join(claudeDir, 'cccccccc-1111-2222-3333-444444444444.jsonl');
  writeFileSync(claudeLog, [
    JSON.stringify({ timestamp: new Date(nowMs - 46_000).toISOString(), cwd: '/app/proj', type: 'user', message: { content: 'Fix bug' } }),
    JSON.stringify({ timestamp: new Date(nowMs - 38_000).toISOString(), cwd: '/app/proj', type: 'assistant', message: { model: 'claude-sonnet-4', usage: { input_tokens: 900, output_tokens: 300 }, content: [] } }),
  ].join('\n') + '\n');
  setMtime(claudeLog, nowMs - 38_000);

  // DeepSeek CLI
  const deepseekDir = join(root, '.deepseek-cli', 'sessions');
  mkdirSync(deepseekDir, { recursive: true });
  const deepseekLog = join(deepseekDir, 'ds-session-01.jsonl');
  writeFileSync(deepseekLog, [
    JSON.stringify({ timestamp: new Date(nowMs - 42_000).toISOString(), model: 'deepseek-r1', role: 'user', content: 'Benchmark SQL', usage: { total_tokens: 800 } }),
  ].join('\n') + '\n');
  setMtime(deepseekLog, nowMs - 42_000);

  // OpenCode SQLite
  const opencodeDir = join(root, '.local', 'share', 'opencode');
  mkdirSync(opencodeDir, { recursive: true });
  const opencodeDb = join(opencodeDir, 'opencode.db');
  const db = new RealDatabaseSync(opencodeDb);
  db.exec('CREATE TABLE session (id TEXT, title TEXT, time_updated INTEGER, time_created INTEGER)');
  db.prepare('INSERT INTO session (id, title, time_updated, time_created) VALUES (?, ?, ?, ?)').run(
    'oc-sess-01',
    'SQLite cached query',
    nowMs - 32_000,
    nowMs - 46_000,
  );
  db.close();
  setMtime(opencodeDb, nowMs - 32_000);

  // Quota Guard 3 JSON files
  const qgPluginDir = join(root, '.gemini', 'config', 'plugins', 'antigravity-quota-guard');
  mkdirSync(qgPluginDir, { recursive: true });
  const qgPluginPath = join(qgPluginDir, 'plugin.json');
  const qgConfigPath = join(root, '.gemini', 'config', 'agy-guard.json');
  const qgStatsPath = join(root, '.gemini', 'config', 'agy-guard-stats.json');
  writeFileSync(qgPluginPath, JSON.stringify({ name: 'antigravity-quota-guard', version: '0.4.0' }));
  writeFileSync(qgConfigPath, JSON.stringify({ enabled: true, mode: 'balanced', contextWarnTokens: 120000 }));
  writeFileSync(qgStatsPath, JSON.stringify({
    lastEventAt: new Date(nowMs - 10_000).toISOString(),
    totals: { hookInvocations: 17, duplicateReadsBlocked: 3, estSavedReadTokens: 6400 },
  }));

  return {
    root,
    mainId,
    childId,
    extraIds,
    mainLog,
    childLog,
    extraLogs,
    codexLog,
    copilotLog,
    claudeLog,
    deepseekLog,
    opencodeDb,
    qgPluginPath,
    qgConfigPath,
    qgStatsPath,
  };
}

test('idle /api/state polls perform zero JSONL reads, zero Quota Guard reads, and zero SQLite opens', async () => {
  const nowMs = Date.now();
  const fx = createRichFixture(nowMs);
  try {
    const mod = await loadMainWithHome(fx.root);
    assert.equal(typeof mod.apiState, 'function');

    for (const scope of ['all', 'current']) {
      // Cold poll populates caches
      const first = mod.apiState({ conversationId: fx.mainId, scope, lang: 'en' });
      assert.ok(first.etag);
      assert.ok(first.agents.length >= 2);

      // 20 consecutive idle polls with matching ETag
      resetIoCounts();
      for (let i = 0; i < 20; i++) {
        const res = mod.apiState({ conversationId: fx.mainId, scope, lang: 'en', etag: first.etag });
        assert.deepEqual(res, { unchanged: true, etag: first.etag });
      }

      assert.equal(ioCounts.openSync, 0, `[${scope}] idle polls must not call openSync`);
      assert.equal(ioCounts.readFileSync, 0, `[${scope}] idle polls must not call readFileSync`);
      assert.equal(ioCounts.dbOpen, 0, `[${scope}] idle polls must not open opencode.db`);
    }

    // Mutating a single JSONL file should re-read ONLY that file while unchanged JSONL/JSON/SQLite hit parse caches
    resetIoCounts();
    appendFileSync(
      fx.codexLog,
      JSON.stringify({ timestamp: new Date(nowMs - 10_000).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 9999 } } } }) + '\n',
    );
    const updated = mod.apiState({ conversationId: fx.mainId, scope: 'all', lang: 'en', etag: 'stale' });
    assert.equal(updated.unchanged, undefined);
    assert.equal(ioCounts.openSync, 1, 'Only the single modified JSONL file should be opened');
    assert.equal(ioCounts.openSyncPaths[0], fx.codexLog);
    assert.equal(ioCounts.readFileSync, 0, 'Unchanged Quota Guard JSON files should hit jsonParseCache');
    assert.equal(ioCounts.dbOpen, 0, 'Unchanged opencode.db should hit opencodeSqliteCache');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('functional equivalence between cached and uncached snapshots across scopes, langs, appends, and deletions', async () => {
  const nowMs = Date.now();
  const fx = createRichFixture(nowMs);
  try {
    const mod = await loadMainWithHome(fx.root);

    const assertEquivalent = (label) => {
      for (const scope of ['current', 'all']) {
        for (const lang of ['en', 'tr']) {
          // Warm call via /api/state (may hit snapshot cache or parse caches)
          const first = mod.apiState({ conversationId: fx.mainId, scope, lang });
          const second = mod.apiState({ conversationId: fx.mainId, scope, lang });
          const unchanged = mod.apiState({ conversationId: fx.mainId, scope, lang, etag: first.etag });
          assert.deepEqual(unchanged, { unchanged: true, etag: first.etag }, `${label} [${scope}/${lang}] unchanged fast path`);

          // Fresh uncached baseline
          mod.clearCaches();
          const uncached = mod.buildLiveSnapshot(fx.mainId, scope, lang);

          assert.equal(first.etag, uncached.etag, `${label} [${scope}/${lang}] first etag mismatch`);
          assert.deepEqual(stripTimestamp(first), stripTimestamp(uncached), `${label} [${scope}/${lang}] first payload mismatch`);
          assert.equal(second.etag, uncached.etag, `${label} [${scope}/${lang}] cached snapshot etag mismatch`);
          assert.deepEqual(stripTimestamp(second), stripTimestamp(uncached), `${label} [${scope}/${lang}] cached snapshot payload mismatch`);
        }
      }
    };

    // 1. Initial state
    assertEquivalent('initial');

    // 2. Append to active Antigravity transcript
    appendFileSync(
      fx.mainLog,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 2,
        created_at: new Date(nowMs - 5_000).toISOString(),
        model: 'gemini-4-argon-orchestrator',
        input_tokens: 777,
        cache_read_tokens: 2000,
        output_tokens: 111,
        tool_calls: [{ name: 'edit_file', args: { Path: '/app/proj/cache.mjs' } }],
      }) + '\n',
    );
    assertEquivalent('after-antigravity-append');

    // 3. Update an unpicked (non-top-10) Antigravity UUID directory to promote it
    const oldestExtraLog = fx.extraLogs[fx.extraLogs.length - 1];
    appendFileSync(
      oldestExtraLog,
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: new Date(nowMs - 1_000).toISOString(),
        content: '<USER_REQUEST>Promoted session</USER_REQUEST>',
        model: 'gemini-4-neon',
      }) + '\n',
    );
    setMtime(oldestExtraLog, nowMs);
    assertEquivalent('after-unpicked-session-promoted');

    // 4. Update Quota Guard stats JSON
    writeFileSync(fx.qgStatsPath, JSON.stringify({
      lastEventAt: new Date(nowMs).toISOString(),
      totals: { hookInvocations: 99, duplicateReadsBlocked: 12, estSavedReadTokens: 25000 },
    }));
    assertEquivalent('after-quota-guard-update');

    // 5. Update OpenCode SQLite in WAL mode (verifies opencode.db-wal invalidation)
    const db = new RealDatabaseSync(fx.opencodeDb);
    db.exec('PRAGMA journal_mode = WAL');
    db.prepare('INSERT INTO session (id, title, time_updated, time_created) VALUES (?, ?, ?, ?)').run(
      'oc-sess-02',
      'WAL mode update',
      nowMs,
      nowMs - 5_000,
    );
    // Keep WAL uncheckpointed by not running full checkpoint, just close or leave wal
    db.close();
    assertEquivalent('after-opencode-wal-update');

    // 6. Delete a CLI log and a Quota Guard file
    unlinkSync(fx.claudeLog);
    unlinkSync(fx.qgConfigPath);
    assertEquivalent('after-file-deletions');

    // 7. Write invalid JSON into Quota Guard stats (graceful fallback)
    writeFileSync(fx.qgStatsPath, '{not-valid-json');
    assertEquivalent('after-malformed-quota-guard-json');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('ACTIVE_WINDOW_MS expiry invalidates fast path and transitions active agents to idle on time', async () => {
  const realNow = Date.now;
  let fakeNow = 1_800_000_000_000;
  Date.now = () => fakeNow;

  const fx = createRichFixture(fakeNow);
  try {
    const mod = await loadMainWithHome(fx.root);

    // Child agent has mtimeMs = fakeNow - 30_000, so it expires at fakeNow + 150_000
    const initial = mod.apiState({ conversationId: fx.mainId, scope: 'current', lang: 'en' });
    const childBefore = initial.agents.find((a) => a.id === fx.childId);
    assert.equal(childBefore.status, 'active');

    // Advance clock to just before earliest active expiry (child expires at +150_000; copilot at +140_000; deepseek at +138_000)
    // Earliest active non-current agent is deepseek/copilot (mtimeMs = fakeNow - 42_000 -> expiry = fakeNow + 138_000)
    fakeNow += 100_000;
    resetIoCounts();
    const stillFresh = mod.apiState({ conversationId: fx.mainId, scope: 'current', lang: 'en', etag: initial.etag });
    assert.deepEqual(stillFresh, { unchanged: true, etag: initial.etag });
    assert.equal(ioCounts.openSync, 0);

    // Advance past child's ACTIVE_WINDOW_MS (180_000 ms after child mtimeMs = initialNow - 30_000 -> +150_001)
    fakeNow += 60_000; // total +160_000 ms
    const afterExpiry = mod.apiState({ conversationId: fx.mainId, scope: 'current', lang: 'en', etag: initial.etag });
    assert.equal(afterExpiry.unchanged, undefined, 'Fast path must invalidate once ACTIVE_WINDOW_MS expires');
    assert.notEqual(afterExpiry.etag, initial.etag);

    const childAfter = afterExpiry.agents.find((a) => a.id === fx.childId);
    assert.equal(childAfter.status, 'idle');

    // Verify exact equivalence with uncached buildLiveSnapshot at the expired timestamp
    mod.clearCaches();
    const uncached = mod.buildLiveSnapshot(fx.mainId, 'current', 'en');
    assert.equal(afterExpiry.etag, uncached.etag);
    assert.deepEqual(stripTimestamp(afterExpiry), stripTimestamp(uncached));

    // Once transitioned to idle, subsequent polls hit fast path again with 0 I/O
    resetIoCounts();
    const idleAgain = mod.apiState({ conversationId: fx.mainId, scope: 'current', lang: 'en', etag: afterExpiry.etag });
    assert.deepEqual(idleAgain, { unchanged: true, etag: afterExpiry.etag });
    assert.equal(ioCounts.openSync, 0);
  } finally {
    Date.now = realNow;
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('OpenCode SQLite cache invalidates on uncheckpointed opencode.db-wal writes and skips reopening when idle', async () => {
  const nowMs = Date.now();
  const fx = createRichFixture(nowMs);
  let writerDb = null;
  try {
    writerDb = new RealDatabaseSync(fx.opencodeDb);
    writerDb.exec('PRAGMA journal_mode = WAL');
    writerDb.exec('PRAGMA wal_autocheckpoint = 0');

    const mod = await loadMainWithHome(fx.root);
    const first = mod.apiState({ conversationId: fx.mainId, scope: 'all', lang: 'en' });
    assert.ok(first.agents.some((a) => a.id === 'opencode-oc-sess-'));

    // Idle poll must not reopen opencode.db
    resetIoCounts();
    const idle = mod.apiState({ conversationId: fx.mainId, scope: 'all', lang: 'en', etag: first.etag });
    assert.deepEqual(idle, { unchanged: true, etag: first.etag });
    assert.equal(ioCounts.dbOpen, 0);

    // Write a new session row into WAL without checkpointing opencode.db
    writerDb.prepare('INSERT INTO session (id, title, time_updated, time_created) VALUES (?, ?, ?, ?)').run(
      'wal-live-99',
      'Live WAL session',
      nowMs + 1000,
      nowMs,
    );

    resetIoCounts();
    const afterWalWrite = mod.apiState({ conversationId: fx.mainId, scope: 'all', lang: 'en', etag: first.etag });
    assert.equal(afterWalWrite.unchanged, undefined, 'WAL write must invalidate snapshot fast path');
    assert.equal(ioCounts.dbOpen, 1, 'opencode.db should be reopened once to read WAL update');
    assert.ok(
      afterWalWrite.agents.some((a) => a.humanSummary === 'Live WAL session'),
      'Snapshot must reflect newly written WAL row',
    );

    // Subsequent idle polls must not reopen opencode.db
    resetIoCounts();
    const idleAfterWal = mod.apiState({ conversationId: fx.mainId, scope: 'all', lang: 'en', etag: afterWalWrite.etag });
    assert.deepEqual(idleAfterWal, { unchanged: true, etag: afterWalWrite.etag });
    assert.equal(ioCounts.dbOpen, 0);
  } finally {
    try { writerDb?.close(); } catch {}
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('parse cache stays bounded at or below max entry cap after scanning >300 distinct files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-cap-test-'));
  try {
    const brainDir = join(root, '.gemini', 'antigravity', 'brain');
    const nowMs = Date.now();
    const ids = [];

    // Create 320 distinct Antigravity UUID directories with transcript.jsonl and swarm/members.json
    for (let i = 0; i < 320; i++) {
      const id = `22222222-2222-4222-8222-${String(i).padStart(12, '0')}`;
      ids.push(id);
      const logsDir = join(brainDir, id, '.system_generated', 'logs');
      const swarmDir = join(brainDir, id, '.system_generated', 'swarm');
      mkdirSync(logsDir, { recursive: true });
      mkdirSync(swarmDir, { recursive: true });
      writeFileSync(
        join(logsDir, 'transcript.jsonl'),
        JSON.stringify({
          type: 'USER_INPUT',
          created_at: new Date(nowMs - i * 1000).toISOString(),
          content: `<USER_REQUEST>Session ${i}</USER_REQUEST>`,
          model: 'gemini-4-hydrogen',
        }) + '\n',
      );
      writeFileSync(join(swarmDir, 'members.json'), JSON.stringify({ members: {} }));
    }

    const mod = await loadMainWithHome(root);
    for (const id of ids) {
      mod.buildLiveSnapshot(id, 'current', 'en');
    }

    const stats = mod.getCacheStats();
    assert.ok(stats.parseCacheMaxEntries <= 256, 'Max entries cap should be <= 256');
    assert.ok(
      stats.jsonlParseCacheSize <= stats.parseCacheMaxEntries,
      `jsonlParseCacheSize (${stats.jsonlParseCacheSize}) exceeded cap (${stats.parseCacheMaxEntries})`,
    );
    assert.equal(stats.jsonlParseCacheSize, stats.parseCacheMaxEntries, 'jsonlParseCache should be filled up to cap');
    assert.ok(
      stats.jsonParseCacheSize <= stats.parseCacheMaxEntries,
      `jsonParseCacheSize (${stats.jsonParseCacheSize}) exceeded cap (${stats.parseCacheMaxEntries})`,
    );
    assert.equal(stats.jsonParseCacheSize, stats.parseCacheMaxEntries, 'jsonParseCache should be filled up to cap');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('security: conversationId validation and BRAIN_DIR containment', () => {
  const VALID_ID = '11111111-2222-3333-4444-555555555555';
  const VALID_SWARM_CHILD_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const SYMLINK_ESCAPE_ID = '99999999-8888-7777-6666-555555555555';
  const TRAVERSAL_ID = '../../../../outside-brain-canary';
  const SWARM_TRAVERSAL_ID = '../../../../outside-swarm-canary';

  const BASELINE_MARKER = 'BASELINE_VALID_SESSION_MARKER';
  const VALID_SWARM_MARKER = 'VALID_SWARM_CHILD_MARKER';
  const OUTSIDE_BRAIN_MARKER = 'OUTSIDE_BRAIN_CANARY_MARKER';
  const OUTSIDE_SWARM_MARKER = 'OUTSIDE_SWARM_CANARY_MARKER';
  const OUTSIDE_SYMLINK_MARKER = 'OUTSIDE_SYMLINK_CANARY_MARKER';

  let tempRoot;
  let tempHome;
  let brainDir;
  let mainMod;
  let stateHandler;
  let mockApp;

  function writeSecurityTranscript(baseDir, marker) {
    const logsDir = join(baseDir, '.system_generated', 'logs');
    mkdirSync(logsDir, { recursive: true });
    const line = JSON.stringify({
      type: 'USER_INPUT',
      content: marker,
      created_at: new Date().toISOString(),
      model: 'gemini-3-pro',
    });
    writeFileSync(join(logsDir, 'transcript.jsonl'), `${line}\n`, 'utf-8');
  }

  before(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'agy-studio-test-'));
    tempHome = join(tempRoot, 'home');
    brainDir = join(tempHome, '.gemini', 'antigravity', 'brain');
    mkdirSync(brainDir, { recursive: true });

    // Valid session inside BRAIN_DIR
    const validDir = join(brainDir, VALID_ID);
    writeSecurityTranscript(validDir, BASELINE_MARKER);

    // Valid swarm child inside BRAIN_DIR
    const validSwarmDir = join(brainDir, VALID_SWARM_CHILD_ID);
    writeSecurityTranscript(validSwarmDir, VALID_SWARM_MARKER);

    // Outside-BRAIN_DIR canary transcripts matching ../../../../<name> from BRAIN_DIR
    // BRAIN_DIR is <tempRoot>/home/.gemini/antigravity/brain (4 levels below tempRoot)
    const outsideBrainDir = join(tempRoot, 'outside-brain-canary');
    writeSecurityTranscript(outsideBrainDir, OUTSIDE_BRAIN_MARKER);

    const outsideSwarmDir = join(tempRoot, 'outside-swarm-canary');
    writeSecurityTranscript(outsideSwarmDir, OUTSIDE_SWARM_MARKER);

    // Symlink escape inside BRAIN_DIR using a syntactically valid UUID name
    const outsideSymlinkTarget = join(tempRoot, 'outside-symlink-target');
    writeSecurityTranscript(outsideSymlinkTarget, OUTSIDE_SYMLINK_MARKER);
    symlinkSync(outsideSymlinkTarget, join(brainDir, SYMLINK_ESCAPE_ID), 'dir');

    // swarm/members.json containing both a valid swarm child and a traversal payload
    const swarmDir = join(validDir, '.system_generated', 'swarm');
    mkdirSync(swarmDir, { recursive: true });
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          legitWorker: { conversationId: VALID_SWARM_CHILD_ID, role: 'worker' },
          evilTraversal: { conversationId: SWARM_TRAVERSAL_ID, role: 'worker' },
          evilSymlink: { conversationId: SYMLINK_ESCAPE_ID, role: 'worker' },
          evilNonString: { conversationId: [TRAVERSAL_ID], role: 'worker' },
        },
      }),
      'utf-8',
    );

    mainMod = await loadMainWithHome(tempHome);
    mockApp = mainMod.mockApp;
    assert.ok(mockApp, 'Expected SidecarApp mock to be instantiated');
    stateHandler = mockApp.routes.get('/api/state')?.handler;
    assert.equal(typeof stateHandler, 'function', 'Expected /api/state handler to be registered');
  });

  after(() => {
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('isValidConversationId accepts hex/UUID IDs and rejects traversal or non-strings', () => {
    const { isValidConversationId } = mainMod;
    assert.equal(isValidConversationId(VALID_ID), true);
    assert.equal(isValidConversationId(VALID_ID.toUpperCase()), true);
    assert.equal(isValidConversationId('0123456789abcdef0123'), true);

    assert.equal(isValidConversationId(''), false);
    assert.equal(isValidConversationId('short-id-123'), false);
    assert.equal(isValidConversationId(TRAVERSAL_ID), false);
    assert.equal(isValidConversationId(`${VALID_ID}/../../etc/passwd`), false);
    assert.equal(isValidConversationId(`${VALID_ID}\\..\\etc`), false);
    assert.equal(isValidConversationId('..'), false);
    assert.equal(isValidConversationId(null), false);
    assert.equal(isValidConversationId(undefined), false);
    assert.equal(isValidConversationId(12345678901234567890n), false);
    assert.equal(isValidConversationId([VALID_ID]), false);
    assert.equal(isValidConversationId({ toString: () => VALID_ID }), false);
  });

  test('resolveBrainSubpath allows valid paths inside BRAIN_DIR and rejects traversal or symlink escapes', () => {
    const { resolveBrainSubpath } = mainMod;
    const validPath = resolveBrainSubpath(VALID_ID, '.system_generated', 'logs', 'transcript.jsonl');
    assert.equal(validPath, join(brainDir, VALID_ID, '.system_generated', 'logs', 'transcript.jsonl'));

    assert.equal(resolveBrainSubpath(TRAVERSAL_ID, '.system_generated', 'logs', 'transcript.jsonl'), null);
    assert.equal(resolveBrainSubpath(VALID_ID, '..', '..', 'outside-brain-canary'), null);
    assert.equal(resolveBrainSubpath([VALID_ID], '.system_generated', 'logs', 'transcript.jsonl'), null);
    assert.equal(resolveBrainSubpath(SYMLINK_ESCAPE_ID, '.system_generated', 'logs', 'transcript.jsonl'), null);
  });

  test('/api/state reads valid UUIDs and rejects traversal in query params and swarm/members.json', () => {
    mockApp.config = {};
    const baselineSnap = stateHandler({ conversationId: VALID_ID, scope: 'current', lang: 'en' });
    const currentSnap = stateHandler({ conversationId: TRAVERSAL_ID, scope: 'current', lang: 'en' });
    const allSnap = stateHandler({ conversationId: TRAVERSAL_ID, scope: 'all', lang: 'en' });

    const baselineJson = JSON.stringify(baselineSnap);
    const currentJson = JSON.stringify(currentSnap);
    const allJson = JSON.stringify(allSnap);

    // Valid baseline session and valid swarm child are present
    assert.ok(baselineJson.includes(BASELINE_MARKER), 'baselineJson should include valid session marker');
    assert.ok(baselineJson.includes(VALID_SWARM_MARKER), 'baselineJson should include valid swarm child marker');
    assert.equal(baselineSnap.currentConversationId, VALID_ID);

    // Outside-BRAIN_DIR canary markers must never appear in any response
    for (const [label, payload] of [
      ['baselineJson', baselineJson],
      ['currentJson', currentJson],
      ['allJson', allJson],
    ]) {
      assert.ok(!payload.includes(OUTSIDE_BRAIN_MARKER), `${label} must exclude outside-brain canary`);
      assert.ok(!payload.includes(OUTSIDE_SWARM_MARKER), `${label} must exclude outside-swarm canary`);
      assert.ok(!payload.includes(OUTSIDE_SYMLINK_MARKER), `${label} must exclude outside-symlink canary`);
    }

    // Invalid traversal conversationId must fall back to null and not echo payload
    assert.equal(currentSnap.currentConversationId, null);
    assert.equal(allSnap.currentConversationId, null);
    assert.ok(!currentJson.includes(TRAVERSAL_ID));
    assert.ok(!allJson.includes(TRAVERSAL_ID));
  });

  test('/api/state rejects non-string conversationId values and invalid config fallback safely', () => {
    mockApp.config = { conversationId: TRAVERSAL_ID };

    const fromConfigSnap = stateHandler({ scope: 'current', lang: 'en' });
    assert.equal(fromConfigSnap.currentConversationId, null);
    assert.ok(!JSON.stringify(fromConfigSnap).includes(OUTSIDE_BRAIN_MARKER));

    const fromArraySnap = stateHandler({ conversationId: [TRAVERSAL_ID], scope: 'current', lang: 'en' });
    assert.equal(fromArraySnap.currentConversationId, null);
    assert.ok(!JSON.stringify(fromArraySnap).includes(OUTSIDE_BRAIN_MARKER));

    const fromObjectSnap = stateHandler({
      conversationId: { toString: () => TRAVERSAL_ID },
      scope: 'all',
      lang: 'en',
    });
    assert.equal(fromObjectSnap.currentConversationId, null);
    assert.ok(!JSON.stringify(fromObjectSnap).includes(OUTSIDE_BRAIN_MARKER));

    const fromSymlinkSnap = stateHandler({ conversationId: SYMLINK_ESCAPE_ID, scope: 'current', lang: 'en' });
    assert.ok(!JSON.stringify(fromSymlinkSnap).includes(OUTSIDE_SYMLINK_MARKER));

    mockApp.config = {};
  });
});
