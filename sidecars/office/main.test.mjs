import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
let originalHome;
let originalUserProfile;
let mainMod;
let stateHandler;
let mockApp;

function writeTranscript(baseDir, marker) {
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
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  tempRoot = mkdtempSync(join(tmpdir(), 'agy-studio-test-'));
  tempHome = join(tempRoot, 'home');
  brainDir = join(tempHome, '.gemini', 'antigravity', 'brain');
  mkdirSync(brainDir, { recursive: true });

  // Valid session inside BRAIN_DIR
  const validDir = join(brainDir, VALID_ID);
  writeTranscript(validDir, BASELINE_MARKER);

  // Valid swarm child inside BRAIN_DIR
  const validSwarmDir = join(brainDir, VALID_SWARM_CHILD_ID);
  writeTranscript(validSwarmDir, VALID_SWARM_MARKER);

  // Outside-BRAIN_DIR canary transcripts matching ../../../../<name> from BRAIN_DIR
  // BRAIN_DIR is <tempRoot>/home/.gemini/antigravity/brain (4 levels below tempRoot)
  const outsideBrainDir = join(tempRoot, 'outside-brain-canary');
  writeTranscript(outsideBrainDir, OUTSIDE_BRAIN_MARKER);

  const outsideSwarmDir = join(tempRoot, 'outside-swarm-canary');
  writeTranscript(outsideSwarmDir, OUTSIDE_SWARM_MARKER);

  // Symlink escape inside BRAIN_DIR using a syntactically valid UUID name
  const outsideSymlinkTarget = join(tempRoot, 'outside-symlink-target');
  writeTranscript(outsideSymlinkTarget, OUTSIDE_SYMLINK_MARKER);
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

  // Register ESM loader hook to mock sidecar_sdk before importing main.mjs
  const mockSdkSource = `
    export class SidecarApp {
      constructor() {
        this.config = {};
        this.routes = new Map();
        this.pages = new Map();
        globalThis.__mockSidecarApp = this;
      }
      page(path, handler) {
        this.pages.set(path, handler);
      }
      api(path, handler, method = 'GET') {
        this.routes.set(path, { handler, method });
      }
      run() {
        this.started = true;
      }
    }
  `;
  const loaderSource = `
    export async function resolve(specifier, context, nextResolve) {
      if (specifier === 'sidecar_sdk') {
        return { url: 'mock://sidecar_sdk', shortCircuit: true };
      }
      return nextResolve(specifier, context);
    }
    export async function load(url, context, nextLoad) {
      if (url === 'mock://sidecar_sdk') {
        return {
          format: 'module',
          source: ${JSON.stringify(mockSdkSource)},
          shortCircuit: true,
        };
      }
      return nextLoad(url, context);
    }
  `;
  register(`data:text/javascript,${encodeURIComponent(loaderSource)}`);

  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
  mainMod = await import('./main.mjs');
  mockApp = globalThis.__mockSidecarApp;
  assert.ok(mockApp, 'Expected SidecarApp mock to be instantiated');
  stateHandler = mockApp.routes.get('/api/state')?.handler;
  assert.equal(typeof stateHandler, 'function', 'Expected /api/state handler to be registered');
});

after(() => {
  if (originalHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = originalHome;
  }
  if (originalUserProfile === undefined) {
    delete process.env.USERPROFILE;
  } else {
    process.env.USERPROFILE = originalUserProfile;
  }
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

test('native /swarm members.json (snake_case conversation_id), pending/killed workers, and worker-side lookup', () => {
  const COORD_ID = '22222222-3333-4444-5555-666666666666';
  const WORKER_ACTIVE_ID = '33333333-4444-5555-6666-777777777777';
  const WORKER_KILLED_ID = '44444444-5555-6666-7777-888888888888';
  const WORKER_PENDING_ID = '55555555-6666-7777-8888-999999999999';

  const nowIso = new Date().toISOString();
  const coordDir = join(brainDir, COORD_ID);
  const coordLogs = join(coordDir, '.system_generated', 'logs');
  mkdirSync(coordLogs, { recursive: true });
  writeFileSync(
    join(coordLogs, 'transcript.jsonl'),
    [
      JSON.stringify({ type: 'USER_INPUT', content: 'Run native swarm audit', created_at: nowIso, model: 'gemini-4-neon-high' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: nowIso,
        model: 'gemini-4-neon-high',
        tool_calls: [{ name: 'swarm', args: { action: '"add"', name: '"arch-bugs"' } }],
      }),
    ].join('\n') + '\n',
    'utf-8',
  );

  const workerDir = join(brainDir, WORKER_ACTIVE_ID);
  const workerLogs = join(workerDir, '.system_generated', 'logs');
  mkdirSync(workerLogs, { recursive: true });
  writeFileSync(
    join(workerLogs, 'transcript.jsonl'),
    [
      JSON.stringify({ type: 'USER_INPUT', content: 'Audit architecture', created_at: nowIso, model: 'gemini-4-neon-high' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: nowIso,
        model: 'gemini-4-neon-high',
        tool_calls: [{ name: 'read_board', args: { since: '1' } }, { name: 'post_message', args: { text: '"@coordinator [done]"' } }],
      }),
    ].join('\n') + '\n',
    'utf-8',
  );

  const killedDir = join(brainDir, WORKER_KILLED_ID);
  writeTranscript(killedDir, 'KILLED_WORKER_MARKER');

  const swarmDir = join(coordDir, '.system_generated', 'swarm');
  mkdirSync(swarmDir, { recursive: true });
  writeFileSync(
    join(swarmDir, 'members.json'),
    JSON.stringify({
      title: 'Native Swarm Audit',
      members: {
        coordinator: { conversation_id: COORD_ID, role: 'coordinator', phase: 'RUNNING', killed: false, model: 'gemini-4-neon-high' },
        'arch-bugs': { conversation_id: WORKER_ACTIVE_ID, role: 'worker', phase: 'RUNNING', killed: false, model: 'gemini-4-neon-high' },
        'old-worker': { conversation_id: WORKER_KILLED_ID, role: 'worker', phase: 'STOPPED', killed: true, model: 'gemini-4-carbon-high' },
        'fresh-worker': { conversation_id: WORKER_PENDING_ID, role: 'worker', phase: 'RUNNING', killed: false, model: 'gemini-4-hydrogen-high' },
        'bad-worker': { conversation_id: SWARM_TRAVERSAL_ID, role: 'worker', phase: 'RUNNING', killed: false },
      },
    }),
    'utf-8',
  );

  mainMod.clearCaches();
  const coordSnap = stateHandler({ conversationId: COORD_ID, scope: 'current', lang: 'en' });
  const coordAgent = coordSnap.agents.find((a) => a.id === COORD_ID);
  const activeWorker = coordSnap.agents.find((a) => a.id === WORKER_ACTIVE_ID);
  const killedWorker = coordSnap.agents.find((a) => a.id === WORKER_KILLED_ID);
  const pendingWorker = coordSnap.agents.find((a) => a.id === WORKER_PENDING_ID);

  assert.ok(coordAgent, 'coordinator should be present');
  assert.equal(coordAgent.category, 'orchestrator');
  assert.equal(coordAgent.role, 'Swarm Coordinator');
  assert.ok(coordAgent.handoffNote.includes('Native Swarm Audit'), 'handoffNote should include swarm title');
  assert.equal(coordAgent.humanStatus, 'Swarm Spawn');

  assert.ok(activeWorker, 'snake_case active swarm worker must be discovered');
  assert.equal(activeWorker.parentId, COORD_ID);
  assert.equal(activeWorker.category, 'swarm');
  assert.equal(activeWorker.status, 'active');
  assert.equal(activeWorker.humanStatus, 'Swarm Post');

  assert.ok(killedWorker, 'killed worker should still appear in roster');
  assert.equal(killedWorker.status, 'idle');
  assert.equal(killedWorker.humanStatus, 'Stopped');

  assert.ok(pendingWorker, 'fresh worker without transcript.jsonl yet should appear immediately');
  assert.equal(pendingWorker.parentId, COORD_ID);
  assert.equal(pendingWorker.category, 'swarm');
  assert.equal(pendingWorker.status, 'active');
  assert.equal(pendingWorker.humanStatus, 'Starting');

  // Opening This Chat from a worker conversation should reverse-locate the coordinator & siblings
  const workerViewSnap = stateHandler({ conversationId: WORKER_ACTIVE_ID, scope: 'current', lang: 'tr' });
  assert.ok(workerViewSnap.agents.some((a) => a.id === COORD_ID), 'worker view should include coordinator');
  assert.ok(workerViewSnap.agents.some((a) => a.id === WORKER_PENDING_ID), 'worker view should include sibling workers');
  const trCoord = workerViewSnap.agents.find((a) => a.id === COORD_ID);
  assert.equal(trCoord.role, 'Swarm Koordinatörü');
});
