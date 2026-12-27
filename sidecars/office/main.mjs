/**
 * AGY Studio — Native Antigravity Plugin Sidecar Backend
 *
 * Uses the official `sidecar_sdk` (SidecarApp) and reads local session logs strictly read-only:
 *   1. Google Antigravity: ~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl & swarm/members.json
 *   2. Claude Code:        ~/.claude/projects/<project>/<session>.jsonl
 *   3. OpenAI Codex CLI:   ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
 *   4. GitHub Copilot CLI: ~/.copilot/session-state/<uuid>/events.jsonl
 *   5. OpenCode:           ~/.local/share/opencode/ (or %LOCALAPPDATA%/opencode/) [v2 SQLite & v1 JSON]
 *   6. DeepSeek CLI:       ~/.local/share/deepseek-cli/, ~/.deepseek-cli/, ~/.deepcode/, $DSH_HOME/sessions/
 *
 * Never reads or touches any auth/credential files. Zero external npm dependencies.
 */

import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp } from 'sidecar_sdk';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOME = homedir();
const XDG_DATA = process.env.XDG_DATA_HOME || join(HOME, '.local', 'share');
const LOCAL_APPDATA = process.env.LOCALAPPDATA || XDG_DATA;

const BRAIN_DIR = join(HOME, '.gemini', 'antigravity', 'brain');
const CONVERSATION_ID_RE = /^[0-9a-f-]{20,}$/i;

export function isValidConversationId(value) {
  return typeof value === 'string' && CONVERSATION_ID_RE.test(value);
}

function isPathInsideDir(baseDir, candidatePath) {
  const rel = relative(baseDir, candidatePath);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function resolveBrainSubpath(convId, ...segments) {
  if (!isValidConversationId(convId)) return null;
  for (const seg of segments) {
    if (typeof seg !== 'string' || !seg) return null;
  }
  const baseDir = resolve(BRAIN_DIR);
  const candidate = resolve(baseDir, convId, ...segments);
  if (!isPathInsideDir(baseDir, candidate)) return null;

  if (existsSync(candidate)) {
    try {
      const realBase = realpathSync(baseDir);
      const realCandidate = realpathSync(candidate);
      if (!isPathInsideDir(realBase, realCandidate)) return null;
    } catch {
      return null;
    }
  }
  return candidate;
}
const QUOTA_GUARD_PLUGIN_JSON = join(HOME, '.gemini', 'config', 'plugins', 'antigravity-quota-guard', 'plugin.json');
const QUOTA_GUARD_CONFIG_PATH = join(HOME, '.gemini', 'config', 'agy-guard.json');
const QUOTA_GUARD_STATS_PATH = join(HOME, '.gemini', 'config', 'agy-guard-stats.json');
const CLAUDE_PROJECTS_DIR = join(HOME, '.claude', 'projects');
const CODEX_SESSIONS_DIR = join(HOME, '.codex', 'sessions');
const COPILOT_SESSIONS_DIR = join(HOME, '.copilot', 'session-state');
const OPENCODE_DIRS = [
  join(LOCAL_APPDATA, 'opencode'),
  join(XDG_DATA, 'opencode'),
  join(HOME, '.opencode'),
];
const DEEPSEEK_DIRS = [
  process.env.DSH_HOME ? join(process.env.DSH_HOME, 'sessions') : null,
  join(XDG_DATA, 'deepseek-cli'),
  join(HOME, '.deepseek-cli'),
  join(HOME, '.deepcode'),
].filter(Boolean);

const ACTIVE_WINDOW_MS = 3 * 60 * 1000;
const RECENT_SESSION_LIMIT = 10;
const HEAD_BYTES = 32 * 1024;
const TAIL_BYTES = 256 * 1024;
const PARSE_CACHE_MAX_ENTRIES = 256;
const SQLITE_CACHE_MAX_ENTRIES = 32;
const SNAPSHOT_CACHE_MAX_ENTRIES = 32;

const jsonlParseCache = new Map();
const jsonParseCache = new Map();
const opencodeSqliteCache = new Map();
const snapshotCache = new Map();

function getBoundedCache(map, key) {
  if (!map.has(key)) return undefined;
  const val = map.get(key);
  map.delete(key);
  map.set(key, val);
  return val;
}

function setBoundedCache(map, key, val, maxEntries = PARSE_CACHE_MAX_ENTRIES) {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, val);
}

function safeStat(filePath) {
  try {
    return statSync(filePath);
  } catch {
    return null;
  }
}

function statSignature(st) {
  return st ? `${st.mtimeMs}:${st.size}` : 'missing';
}

function recordTrackedPath(tracker, filePath, st) {
  if (!tracker) return;
  tracker.set(filePath, statSignature(st));
}

function isTrackedFingerprintValid(tracked) {
  for (const [filePath, expectedSig] of tracked) {
    if (statSignature(safeStat(filePath)) !== expectedSig) return false;
  }
  return true;
}

function readCachedJsonFile(filePath, tracker = null) {
  const st = safeStat(filePath);
  recordTrackedPath(tracker, filePath, st);
  if (!st) {
    jsonParseCache.delete(filePath);
    return { exists: false, mtimeMs: 0, data: null };
  }
  const cached = getBoundedCache(jsonParseCache, filePath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return { exists: true, mtimeMs: cached.mtimeMs, data: cached.data };
  }
  let data = null;
  try {
    data = JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {}
  setBoundedCache(jsonParseCache, filePath, { mtimeMs: st.mtimeMs, size: st.size, data }, PARSE_CACHE_MAX_ENTRIES);
  return { exists: true, mtimeMs: st.mtimeMs, data };
}

export function clearCaches() {
  jsonlParseCache.clear();
  jsonParseCache.clear();
  opencodeSqliteCache.clear();
  snapshotCache.clear();
}

export function getCacheStats() {
  return {
    jsonlParseCacheSize: jsonlParseCache.size,
    jsonParseCacheSize: jsonParseCache.size,
    opencodeSqliteCacheSize: opencodeSqliteCache.size,
    snapshotCacheSize: snapshotCache.size,
    parseCacheMaxEntries: PARSE_CACHE_MAX_ENTRIES,
  };
}

// Optional built-in node:sqlite (Node 22.5+) for OpenCode v2 opencode.db
let DatabaseSync = null;
try {
  const sqliteMod = await import('node:sqlite');
  DatabaseSync = sqliteMod.DatabaseSync || null;
} catch {}

function L(lang, en, tr) {
  return lang === 'tr' ? tr : en;
}

function readJsonlSlices(filePath, tracker = null) {
  let fd = null;
  let st = null;
  try {
    st = statSync(filePath);
    recordTrackedPath(tracker, filePath, st);
    const size = st.size;
    if (size === 0) {
      jsonlParseCache.delete(filePath);
      return { mtimeMs: st.mtimeMs, lines: [] };
    }

    const cached = getBoundedCache(jsonlParseCache, filePath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === size) {
      return { mtimeMs: cached.mtimeMs, lines: cached.lines };
    }

    fd = openSync(filePath, 'r');
    let lines;
    if (size <= HEAD_BYTES + TAIL_BYTES) {
      const buf = Buffer.allocUnsafe(size);
      readSync(fd, buf, 0, size, 0);
      lines = parseJsonLines(buf.toString('utf-8').split('\n'));
    } else {
      const headBuf = Buffer.allocUnsafe(HEAD_BYTES);
      readSync(fd, headBuf, 0, HEAD_BYTES, 0);
      const headLines = headBuf.toString('utf-8').split('\n').slice(0, -1);

      const tailStart = Math.max(HEAD_BYTES, size - TAIL_BYTES);
      const tailLen = size - tailStart;
      const tailBuf = Buffer.allocUnsafe(tailLen);
      readSync(fd, tailBuf, 0, tailLen, tailStart);
      const tailLines = tailBuf.toString('utf-8').split('\n').slice(1);

      lines = [...parseJsonLines(headLines), ...parseJsonLines(tailLines)];
    }

    setBoundedCache(jsonlParseCache, filePath, { mtimeMs: st.mtimeMs, size, lines }, PARSE_CACHE_MAX_ENTRIES);
    return { mtimeMs: st.mtimeMs, lines };
  } catch {
    if (!st) recordTrackedPath(tracker, filePath, null);
    jsonlParseCache.delete(filePath);
    return { mtimeMs: 0, lines: [] };
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
  }
}

function parseJsonLines(rawLines) {
  const out = [];
  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('{')) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {}
  }
  return out;
}

function walkFiles(rootDir, ext, maxDepth = 4, tracker = null) {
  const files = [];
  const rootStat = safeStat(rootDir);
  recordTrackedPath(tracker, rootDir, rootStat);
  if (!rootStat || !rootStat.isDirectory()) return files;
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    try {
      for (const name of readdirSync(dir)) {
        if (name.startsWith('.') || name === 'node_modules') continue;
        const full = join(dir, name);
        try {
          const st = statSync(full);
          if (st.isDirectory()) {
            if (depth < maxDepth) {
              recordTrackedPath(tracker, full, st);
              walk(full, depth + 1);
            }
          } else if (name.endsWith(ext) && !/auth|cred|token|secret/i.test(name)) {
            recordTrackedPath(tracker, full, st);
            files.push({ full, mtimeMs: st.mtimeMs });
          }
        } catch {}
      }
    } catch {}
  }
  walk(rootDir, 0);
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files;
}

function fmtHMS(isoOrMs) {
  try {
    const d = typeof isoOrMs === 'number' ? new Date(isoOrMs) : new Date(isoOrMs);
    if (isNaN(d.getTime())) return '--:--:--';
    return d.toTimeString().slice(0, 8);
  } catch {
    return '--:--:--';
  }
}

function unquote(val) {
  if (val === null || val === undefined) return '';
  return String(val).trim().replace(/^["']+|["']+$/g, '');
}

function decodeArgString(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {}
  }
  return val;
}

function normalizeDirPath(p) {
  const s = unquote(p).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

function extractCwdHintFromCmd(cmdLine) {
  if (!cmdLine || typeof cmdLine !== 'string') return '';
  const patterns = [
    /(?:^|[;&|\n])\s*(?:Set-Location|cd|sl|Push-Location)\s+(?:-Path\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;&|\n]+))/i,
    /\s(?:-C|--cd|--cwd|--add-dir)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|\n]+))/,
  ];
  for (const re of patterns) {
    const m = re.exec(cmdLine);
    if (m) return normalizeDirPath(m[1] || m[2] || m[3] || '');
  }
  return '';
}

/**
 * Detects actual external CLI binary invocations (command position only) so string
 * literals like `'claude-opus-5-5-medium'` inside node/python commands never trigger
 * false positives.
 */
function detectCliInvocations(cmdLine) {
  const found = new Set();
  if (!cmdLine || typeof cmdLine !== 'string') return found;

  // Strip PowerShell here-strings (@"..."@ / @'...'@) so prompt bodies never match.
  const stripped = cmdLine
    .replace(/@"[\s\S]*?"@/g, ' ')
    .replace(/@'[\s\S]*?'@/g, ' ');

  // Split into shell segments outside quotes on ;, &&, ||, |, newline.
  const segments = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (quote) {
      cur += ch;
      if (ch === quote && stripped[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '\n' || ch === '\r') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      continue;
    }
    if (ch === '&' && stripped[i + 1] === '&') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());

  const binMap = {
    codex: 'codex',
    copilot: 'copilot',
    claude: 'claudeCode',
    opencode: 'opencode',
    deepseek: 'deepseek',
    dsh: 'deepseek',
    deepcode: 'deepseek',
  };

  for (const seg of segments) {
    // Strip leading PowerShell call operator `&`, `call`, env assignments (`FOO=bar`), or `npx`.
    let s = seg.replace(/^\s*(?:&\s+|call\s+)?/i, '');
    while (/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]+)\s+/.test(s)) {
      s = s.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]+)\s+/, '');
    }
    if (/^(?:npx|pnpx)\s+/i.test(s)) {
      s = s.replace(/^(?:npx|pnpx)\s+(?:--yes\s+|-y\s+)*/i, '');
    }

    const tokMatch = /^(?:"([^"]+)"|'([^']+)'|([^\s]+))/.exec(s);
    if (!tokMatch) continue;
    const rawBin = (tokMatch[1] || tokMatch[2] || tokMatch[3] || '').replace(/\\/g, '/');
    const base = rawBin.split('/').pop().toLowerCase().replace(/\.(?:exe|cmd|bat|ps1|sh)$/i, '');
    if (binMap[base]) {
      found.add(binMap[base]);
    }
  }

  return found;
}

function matchesCliCalls(timeWindow, sessionFirstTsMs, sessionMtimeMs, sessionCwd) {
  if (!timeWindow) return true;
  if (sessionMtimeMs < timeWindow.minMs || sessionMtimeMs > timeWindow.maxMs) return false;
  const calls = timeWindow.calls;
  if (!Array.isArray(calls) || calls.length === 0) return true;

  const normSessionCwd = normalizeDirPath(sessionCwd);
  return calls.some((c) => {
    // If both command and session report a working directory, they must match.
    if (c.cwd && normSessionCwd) {
      const cwdMatch =
        normSessionCwd === c.cwd ||
        normSessionCwd.startsWith(`${c.cwd}/`) ||
        c.cwd.startsWith(`${normSessionCwd}/`);
      if (!cwdMatch) return false;
    }
    // Session must have started near (or stayed active after) this CLI invocation.
    const startTs = sessionFirstTsMs || sessionMtimeMs;
    const startedAfterCallWindow = startTs >= c.tsMs - 15_000 && startTs <= c.tsMs + 180_000;
    const updatedAfterCall = sessionMtimeMs >= c.tsMs - 5_000;
    return startedAfterCallWindow || (Boolean(c.cwd && normSessionCwd) && updatedAfterCall);
  });
}

function cleanPathLabel(raw) {
  const s = unquote(raw);
  if (!s) return '';
  const norm = s.replace(/\\/g, '/');
  const parts = norm.split('/').filter(Boolean);
  if (parts.length <= 2) return parts.join('/');
  return parts.slice(-2).join('/');
}

function cleanUserPrompt(content) {
  if (!content || typeof content !== 'string') return '';
  const m = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(content);
  const text = (m ? m[1] : content).replace(/\s+/g, ' ').trim();
  return text.slice(0, 90);
}

function extractModelChanges(content) {
  if (!content || typeof content !== 'string') return null;
  const matches = [...content.matchAll(/changed setting `Model Selection` from [^\n]+? to ([^\n.<]+?)(?:\.\s*No need|\n|<|$)/gi)];
  if (!matches.length) return null;
  return matches[matches.length - 1][1].trim();
}

function classifyModelStyle(modelStr) {
  const s = (modelStr || '').toLowerCase();
  const isOrch = s.includes('orchestrator');
  if (s.includes('argon')) return { shortModel: 'Argon', badge: modelStr || 'Gemini 4 Argon', shirt: '#8b5cf6', isOrch };
  if (s.includes('neon')) return { shortModel: 'Neon', badge: modelStr || 'Gemini 4 Neon', shirt: '#0ea5e9', isOrch };
  if (s.includes('carbon')) return { shortModel: 'Carbon', badge: modelStr || 'Gemini 4 Carbon', shirt: '#f59e0b', isOrch };
  if (s.includes('claude') || s.includes('sonnet') || s.includes('opus')) {
    return { shortModel: 'Claude', badge: modelStr || 'Claude', shirt: '#f97316', isOrch };
  }
  if (s.includes('hydrogen') || s.includes('flash')) {
    return { shortModel: 'Hydrogen', badge: modelStr || 'Gemini 4 Hydrogen', shirt: '#06b6d4', isOrch };
  }
  return { shortModel: 'Gemini', badge: modelStr || 'Gemini 4', shirt: '#38bdf8', isOrch };
}

function describeToolAction(toolName, args, lang) {
  const a = args || {};
  switch (toolName) {
    case 'edit_file':
    case 'write_file':
    case 'Edit':
    case 'Write': {
      const target = cleanPathLabel(a.Path || a.path || a.file_path || L(lang, 'file', 'dosya'));
      return {
        stateKind: 'exec',
        humanStatus: L(lang, 'Coding', 'Kod yazıyor'),
        humanSummary: L(lang, `Updating ${target}.`, `${target} dosyasını güncelliyor.`),
        techTarget: target,
        propType: 'plant',
      };
    }
    case 'read_file':
    case 'Read':
    case 'Grep':
    case 'Glob': {
      const target = cleanPathLabel(a.Path || a.path || a.file_path || a.pattern || L(lang, 'file', 'dosya'));
      return {
        stateKind: 'plan',
        humanStatus: L(lang, 'Inspecting', 'İnceliyor'),
        humanSummary: L(lang, `Reading ${target}.`, `${target} dosyasını okuyor.`),
        techTarget: target,
        propType: 'notes',
      };
    }
    case 'run_command':
    case 'Bash': {
      const summary = unquote(a.toolSummary || a.description);
      const cmd = (summary || unquote(a.CommandLine || a.command) || L(lang, 'shell command', 'terminal komutu')).replace(/\s+/g, ' ').trim().slice(0, 64);
      const isTest = /test|analyze|check|verify/i.test(cmd);
      return {
        stateKind: 'exec',
        humanStatus: isTest ? L(lang, 'Testing', 'Test koşuyor') : L(lang, 'Running CLI', 'Komut koşuyor'),
        humanSummary: summary
          ? L(lang, `Running ${summary}.`, `${summary} çalıştırıyor.`)
          : L(lang, `Terminal: ${cmd}`, `Terminal: ${cmd}`),
        techTarget: cmd,
        propType: 'lamp',
      };
    }
    case 'search_web':
    case 'search_marketplace': {
      const q = unquote(a.query || (Array.isArray(a.queries) ? a.queries.join(', ') : '') || 'web').slice(0, 56);
      return {
        stateKind: 'plan',
        humanStatus: L(lang, 'Searching', 'Araştırıyor'),
        humanSummary: L(lang, `Searching for "${q}".`, `"${q}" için araştırma yapıyor.`),
        techTarget: q,
        propType: 'notes',
      };
    }
    case 'invoke_subagent': {
      const role = unquote(a.Role) || unquote(a.TypeName) || L(lang, 'subagent', 'alt ajan');
      const tName = unquote(a.TypeName) || 'subagent';
      return {
        stateKind: 'handoff',
        humanStatus: L(lang, 'Delegated', 'Alt ajan açtı'),
        humanSummary: L(lang, `Delegated task to ${role}.`, `${role} alt ajanına görev devretti.`),
        techTarget: `${tName} (${role})`,
        propType: 'board',
      };
    }
    case 'swarm': {
      const act = unquote(decodeArgString(String(a.action || ''))) || 'team';
      const wName = unquote(decodeArgString(String(a.name || '')));
      const sTitle = unquote(decodeArgString(String(a.title || ''))).slice(0, 48);
      if (act === 'add') {
        return {
          stateKind: 'handoff',
          humanStatus: L(lang, 'Swarm Spawn', 'Swarm ekledi'),
          humanSummary: L(lang, `Spawning Swarm worker ${wName || 'agent'}.`, `${wName || 'Swarm'} çalışanını başlatıyor.`),
          techTarget: `swarm add → ${wName || 'worker'}`,
          propType: 'board',
        };
      }
      if (act === 'status') {
        return {
          stateKind: 'plan',
          humanStatus: L(lang, 'Swarm Status', 'Swarm kontrol'),
          humanSummary: L(lang, 'Checking Swarm worker status.', 'Swarm çalışan durumlarını kontrol ediyor.'),
          techTarget: 'swarm status',
          propType: 'board',
        };
      }
      if (act === 'kill') {
        return {
          stateKind: 'handoff',
          humanStatus: L(lang, 'Swarm Stop', 'Swarm kapattı'),
          humanSummary: L(lang, `Stopping Swarm worker ${wName || 'agent'}.`, `${wName || 'Swarm'} çalışanını sonlandırıyor.`),
          techTarget: `swarm kill → ${wName || 'worker'}`,
          propType: 'board',
        };
      }
      if (act === 'model') {
        return {
          stateKind: 'handoff',
          humanStatus: L(lang, 'Swarm Model', 'Model değiştirdi'),
          humanSummary: L(lang, `Switching Swarm model${wName ? ` (${wName})` : ''}.`, `Swarm modelini değiştiriyor${wName ? ` (${wName})` : ''}.`),
          techTarget: `swarm model${wName ? ` → ${wName}` : ''}`,
          propType: 'board',
        };
      }
      return {
        stateKind: 'handoff',
        humanStatus: L(lang, 'Swarm Coord', 'Swarm yönetiyor'),
        humanSummary: sTitle
          ? L(lang, `Swarm: ${sTitle}`, `Swarm: ${sTitle}`)
          : L(lang, `Coordinating Swarm (${act}).`, `Swarm (${act}) koordinasyonu yapıyor.`),
        techTarget: sTitle ? `swarm ${act} → ${sTitle}` : `swarm ${act}`,
        propType: 'board',
      };
    }
    case 'read_board': {
      return {
        stateKind: 'plan',
        humanStatus: L(lang, 'Swarm Board', 'Swarm panosu'),
        humanSummary: L(lang, 'Reading Swarm message board.', 'Swarm mesaj panosunu okuyor.'),
        techTarget: 'read_board',
        propType: 'board',
      };
    }
    case 'post_message': {
      return {
        stateKind: 'handoff',
        humanStatus: L(lang, 'Swarm Post', 'Panoya yazdı'),
        humanSummary: L(lang, 'Posted update to Swarm board.', 'Swarm panosuna güncelleme gönderdi.'),
        techTarget: 'post_message',
        propType: 'board',
      };
    }
    case 'swarm_wait': {
      return {
        stateKind: 'plan',
        humanStatus: L(lang, 'Waiting (Swarm)', 'Swarm bekliyor'),
        humanSummary: L(lang, 'Waiting for Swarm board updates.', 'Swarm panosundan güncelleme bekliyor.'),
        techTarget: 'swarm_wait',
        propType: 'coffee',
      };
    }
    case 'exit_plan_mode': {
      return {
        stateKind: 'handoff',
        humanStatus: L(lang, 'Handed off', 'Devretti'),
        humanSummary: L(lang, 'Plan ready; handed execution over to Hydrogen.', 'Planı tamamladı, uygulamayı Hydrogen modeline devretti.'),
        techTarget: 'exit_plan_mode → Hydrogen',
        propType: 'board',
      };
    }
    case 'ask_question': {
      return {
        stateKind: 'plan',
        humanStatus: L(lang, 'Waiting input', 'Onay bekliyor'),
        humanSummary: L(lang, 'Waiting for user decision.', 'Kullanıcıdan tasarım/karar seçimi bekliyor.'),
        techTarget: 'ask_question',
        propType: 'board',
      };
    }
    default: {
      return {
        stateKind: 'plan',
        humanStatus: L(lang, 'Working', 'Çalışıyor'),
        humanSummary: L(lang, `Running ${toolName || 'step'}.`, `${toolName || 'İşlem'} adımını yürütüyor.`),
        techTarget: toolName || 'step',
        propType: 'notes',
      };
    }
  }
}

function getContextLimit(modelStr) {
  const s = (modelStr || '').toLowerCase();
  if (s.includes('claude') || s.includes('sonnet') || s.includes('opus')) return 200000;
  if (s.includes('gpt-oss')) return 128000;
  return 1000000;
}

const THINKING_SUFFIX_RE = /(?:-(?:tiered|effort|thinking))?-(minimal|low|medium|high|xhigh|max)$/i;

function getModelFamily(modelName) {
  const lower = String(modelName || '').trim().toLowerCase();
  const match = lower.match(THINKING_SUFFIX_RE);
  return match ? lower.slice(0, match.index) : lower;
}

function classifySwapKind(fromModel, toModel) {
  const fromFam = getModelFamily(fromModel);
  const toFam = getModelFamily(toModel);
  return fromFam && toFam && fromFam === toFam ? 'thinking-tier-shift' : 'model-swap';
}

const SWARM_TOOL_NAMES = new Set(['swarm', 'read_board', 'post_message', 'swarm_wait']);

function registerSwarmRoster(coordId, subagentParentMap, tracker = null) {
  const swarmMembersPath = resolveBrainSubpath(coordId, '.system_generated', 'swarm', 'members.json');
  if (!swarmMembersPath) return null;
  try {
    const swarmFile = readCachedJsonFile(swarmMembersPath, tracker);
    if (!swarmFile.exists || !swarmFile.data || typeof swarmFile.data !== 'object') return null;
    const roster = swarmFile.data;
    const title = typeof roster.title === 'string' ? roster.title.trim() : '';
    let workerCount = 0;
    let activeWorkerCount = 0;

    for (const [memberName, member] of Object.entries(roster?.members || {})) {
      // Antigravity native /swarm writes `conversation_id` (snake_case); keep `conversationId` fallback.
      const cid = member?.conversation_id ?? member?.conversationId;
      if (!isValidConversationId(cid) || cid === coordId) continue;
      // Enforce BRAIN_DIR containment on every roster conversation ID.
      if (!resolveBrainSubpath(cid, '.system_generated', 'logs', 'transcript.jsonl')) continue;

      const killed = Boolean(member?.killed);
      workerCount += 1;
      if (!killed) activeWorkerCount += 1;

      const existing = subagentParentMap.get(cid);
      if (!existing || existing.typeName !== 'swarm') {
        subagentParentMap.set(cid, {
          parentId: coordId,
          role: memberName,
          memberRole: typeof member?.role === 'string' && member.role ? member.role : 'worker',
          typeName: 'swarm',
          killed,
          phase: typeof member?.phase === 'string' ? member.phase : (typeof member?.desired_state === 'string' ? member.desired_state : ''),
          model: String(member?.applied_model || member?.model || member?.desired_model || ''),
          swarmTitle: title,
          rosterMtimeMs: swarmFile.mtimeMs,
        });
      }
    }

    return {
      coordId,
      title,
      workerCount,
      activeWorkerCount,
      mtimeMs: swarmFile.mtimeMs,
    };
  } catch {
    return null;
  }
}

function findSwarmCoordinatorForWorker(workerConvId, subagentParentMap, tracker = null) {
  if (!isValidConversationId(workerConvId)) return null;
  const brainStat = safeStat(BRAIN_DIR);
  if (!brainStat || !brainStat.isDirectory()) return null;

  const candidates = [];
  try {
    for (const name of readdirSync(BRAIN_DIR)) {
      if (!isValidConversationId(name) || name === workerConvId) continue;
      const mp = resolveBrainSubpath(name, '.system_generated', 'swarm', 'members.json');
      if (!mp) continue;
      const st = safeStat(mp);
      if (st) candidates.push({ id: name, mtimeMs: st.mtimeMs });
    }
  } catch {
    return null;
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const cand of candidates.slice(0, 20)) {
    const info = registerSwarmRoster(cand.id, subagentParentMap, tracker);
    if (info && subagentParentMap.get(workerConvId)?.parentId === cand.id) {
      return cand.id;
    }
  }
  return null;
}

function buildPendingSwarmWorkerSession(cid, info, nowMs, lang) {
  const ts = info.rosterMtimeMs || nowMs;
  const model = info.model || null;
  const limit = getContextLimit(model);
  return {
    id: cid,
    mtimeMs: ts,
    firstTsMs: ts,
    lastTsMs: ts,
    selectedModel: model,
    firstPrompt: info.swarmTitle || '',
    latestPrompt: '',
    latestThinking: '',
    totalTokens: 0,
    inExecPhase: false,
    hasSwarmTools: true,
    swarmInfo: null,
    cliUsed: { codex: false, copilot: false, claudeCode: false, opencode: false, deepseek: false },
    cliCalls: { codex: [], copilot: [], claudeCode: [], opencode: [], deepseek: [] },
    history: [
      {
        time: fmtHMS(ts),
        tool: 'swarm',
        target: info.role,
        summary: L(lang, 'Worker starting on Swarm board.', 'Çalışan Swarm panosunda başlıyor.'),
        tech: 'swarm → starting',
        stateKind: 'plan',
        humanStatus: L(lang, 'Starting', 'Başlıyor'),
        propType: 'board',
      },
    ],
    contextWindow: {
      used: 0,
      limit,
      percent: 0,
      lastInput: 0,
      lastCacheRead: 0,
      lastOutput: 0,
      cacheHitRate: 0,
      swapCount: 0,
      lastSwap: null,
      totalTurns: 0,
      timeline: [],
      topSpikes: [],
    },
  };
}

function parseAntigravityEntry(entry, subagentParentMap, lang, tracker = null) {
  const { mtimeMs, lines } = readJsonlSlices(entry.logPath, tracker);
  if (!lines.length) return null;

  let selectedModel = null;
  let firstPrompt = '';
  let latestPrompt = '';
  let latestThinking = '';
  let totalTokens = 0;
  let firstTsMs = mtimeMs;
  let lastTsMs = mtimeMs;
  let inExecPhase = false;
  let hasSwarmTools = false;
  const cliUsed = { codex: false, copilot: false, claudeCode: false, opencode: false, deepseek: false };
  const cliCalls = { codex: [], copilot: [], claudeCode: [], opencode: [], deepseek: [] };
  let lastSubagentRole = null;
  let lastSubagentType = 'subagent';
  const history = [];

  // Context window telemetry tracking
  let prevCtxUsed = null;
  let prevStepIndex = null;
  let prevPlannerModel = null;
  let swapCount = 0;
  let lastSwap = null;
  let lastInput = 0;
  let lastCacheRead = 0;
  let lastOutput = 0;
  let pendingCause = null;
  const timeline = [];
  const spikes = [];

  for (const step of lines) {
    const ts = step.created_at ? Date.parse(step.created_at) : NaN;
    if (!isNaN(ts)) {
      if (ts < firstTsMs) firstTsMs = ts;
      if (ts > lastTsMs) lastTsMs = ts;
    }

    const hasTokenMetrics =
      typeof step.input_tokens === 'number' ||
      typeof step.cache_read_tokens === 'number' ||
      typeof step.output_tokens === 'number';
    if (typeof step.input_tokens === 'number') totalTokens += step.input_tokens;
    if (typeof step.output_tokens === 'number') totalTokens += step.output_tokens;
    if (hasTokenMetrics && step.type === 'PLANNER_RESPONSE') {
      const inp = typeof step.input_tokens === 'number' ? step.input_tokens : 0;
      const cache = typeof step.cache_read_tokens === 'number' ? step.cache_read_tokens : 0;
      const out = typeof step.output_tokens === 'number' ? step.output_tokens : 0;
      const ctxUsed = inp + cache + out;
      if (ctxUsed > 0) {
        const stepTime = fmtHMS(step.created_at || mtimeMs);
        const currIdx = typeof step.step_index === 'number' ? step.step_index : timeline.length;
        const turnModel = typeof step.model === 'string' && step.model.trim() ? step.model.trim() : null;
        if (turnModel) {
          if (prevPlannerModel && turnModel !== prevPlannerModel) {
            swapCount += 1;
            const turnIn = inp + cache;
            const turnHit = turnIn > 0 ? Number(((cache / turnIn) * 100).toFixed(1)) : 0;
            lastSwap = {
              from: prevPlannerModel,
              to: turnModel,
              kind: classifySwapKind(prevPlannerModel, turnModel),
              cacheHitRate: turnHit,
              time: stepTime,
            };
          }
          prevPlannerModel = turnModel;
        }
        timeline.push({ step: currIdx, time: stepTime, used: ctxUsed });
        const stepGap = prevStepIndex !== null ? currIdx - prevStepIndex : 1;
        if (prevCtxUsed !== null && stepGap > 0 && stepGap <= 12) {
          const delta = ctxUsed - prevCtxUsed;
          if (delta > 500 && pendingCause) {
            spikes.push({
              delta,
              tool: pendingCause.tool,
              label: pendingCause.label,
              time: stepTime,
            });
          }
        }
        prevCtxUsed = ctxUsed;
        prevStepIndex = currIdx;
        lastInput = inp;
        lastCacheRead = cache;
        lastOutput = out;
      }
    }

    if (typeof step.model === 'string' && step.model.trim()) {
      if (!selectedModel || !selectedModel.toLowerCase().includes('orchestrator')) {
        selectedModel = step.model.trim();
      }
    }

    if (typeof step.content === 'string') {
      const mc = extractModelChanges(step.content);
      if (mc) selectedModel = mc;
      if (step.type === 'USER_INPUT') {
        const p = cleanUserPrompt(step.content);
        if (p) {
          if (!firstPrompt) firstPrompt = p;
          latestPrompt = p;
          pendingCause = { tool: 'user_input', label: p.slice(0, 48) };
        }
        inExecPhase = false;
      }
      if (step.content.includes('"conversationId"')) {
        const m = /"conversationId"\s*:\s*"([0-9a-f-]{20,})"/i.exec(step.content);
        if (m) {
          const childId = m[1];
          if (!subagentParentMap.has(childId)) {
            subagentParentMap.set(childId, { parentId: entry.id, role: L(lang, 'Subagent', 'Alt Ajan'), typeName: 'subagent' });
          }
        }
      }
    }

    if (typeof step.thinking === 'string' && step.thinking.trim()) {
      const cleanThink = step.thinking.replace(/\s+/g, ' ').trim();
      if (cleanThink) latestThinking = cleanThink.slice(0, 180);
    }

    if (Array.isArray(step.tool_calls)) {
      for (const tc of step.tool_calls) {
        if (!tc || !tc.name) continue;
        if (SWARM_TOOL_NAMES.has(tc.name)) hasSwarmTools = true;
        if (tc.name === 'exit_plan_mode') inExecPhase = true;
        if (tc.name === 'invoke_subagent') {
          lastSubagentRole = unquote(tc.args?.Role) || unquote(tc.args?.TypeName) || L(lang, 'Subagent', 'Alt Ajan');
          lastSubagentType = unquote(tc.args?.TypeName) || 'subagent';
        }
        if (tc.name === 'run_command') {
          const cmdLine = decodeArgString(tc.args?.CommandLine || '');
          const detected = detectCliInvocations(cmdLine);
          if (detected.size > 0) {
            const callTsMs = !isNaN(ts) ? ts : mtimeMs;
            const cwdHint = extractCwdHintFromCmd(cmdLine);
            for (const cliKey of detected) {
              cliUsed[cliKey] = true;
              cliCalls[cliKey].push({ tsMs: callTsMs, cwd: cwdHint });
            }
          }
        }
        const desc = describeToolAction(tc.name, tc.args, lang);
        pendingCause = { tool: tc.name, label: `${tc.name} → ${desc.techTarget}`.slice(0, 64) };
        history.push({
          time: fmtHMS(step.created_at || mtimeMs),
          tool: tc.name,
          target: desc.techTarget,
          summary: desc.humanSummary,
          tech: `${tc.name} → ${desc.techTarget}`,
          stateKind: desc.stateKind,
          humanStatus: desc.humanStatus,
          propType: desc.propType,
        });
      }
    }

    if (step.type === 'GENERIC' && typeof step.content === 'string' && step.content.includes('"conversationId"')) {
      const m = /"conversationId"\s*:\s*"([0-9a-f-]{20,})"/i.exec(step.content);
      if (m && lastSubagentRole) {
        subagentParentMap.set(m[1], {
          parentId: entry.id,
          role: lastSubagentRole,
          typeName: lastSubagentType || 'subagent',
        });
      }
    }
  }

  const swarmInfo = registerSwarmRoster(entry.id, subagentParentMap, tracker);

  const limit = getContextLimit(selectedModel);
  const used = prevCtxUsed || 0;
  const percent = limit > 0 ? Math.min(100, Number(((used / limit) * 100).toFixed(1))) : 0;
  const totalIn = lastInput + lastCacheRead;
  const cacheHitRate = totalIn > 0 ? Number(((lastCacheRead / totalIn) * 100).toFixed(1)) : 0;
  const topSpikes = spikes.sort((a, b) => b.delta - a.delta).slice(0, 5);

  return {
    id: entry.id,
    mtimeMs,
    firstTsMs,
    lastTsMs,
    selectedModel,
    firstPrompt,
    latestPrompt,
    latestThinking,
    totalTokens,
    inExecPhase,
    hasSwarmTools,
    swarmInfo,
    cliUsed,
    cliCalls,
    history,
    contextWindow: {
      used,
      limit,
      percent,
      lastInput,
      lastCacheRead,
      lastOutput,
      cacheHitRate,
      swapCount,
      lastSwap,
      totalTurns: timeline.length,
      timeline: timeline.slice(-40),
      topSpikes,
    },
  };
}

function scanAntigravitySessions(nowMs, currentConvId, scope, lang, tracker = null) {
  const brainStat = safeStat(BRAIN_DIR);
  recordTrackedPath(tracker, BRAIN_DIR, brainStat);
  if (!brainStat || !brainStat.isDirectory()) {
    return { sessions: [], subagentParentMap: new Map(), cliCallerConvId: null, currentSession: null };
  }

  const safeCurrentConvId = isValidConversationId(currentConvId) ? currentConvId : '';
  const subagentParentMap = new Map();
  const parsedSessions = [];

  if (scope === 'current' && safeCurrentConvId) {
    const curPath = resolveBrainSubpath(safeCurrentConvId, '.system_generated', 'logs', 'transcript.jsonl');
    const curStat = curPath ? safeStat(curPath) : null;
    if (curPath) recordTrackedPath(tracker, curPath, curStat);
    if (curStat) {
      try {
        const curParsed = parseAntigravityEntry(
          { id: safeCurrentConvId, logPath: curPath, mtimeMs: curStat.mtimeMs },
          subagentParentMap,
          lang,
          tracker,
        );
        if (curParsed) {
          parsedSessions.push(curParsed);
          let swarmRootId = safeCurrentConvId;

          // If opened directly inside a Swarm worker chat, locate its coordinator so the team appears.
          if (!curParsed.swarmInfo && curParsed.hasSwarmTools && !subagentParentMap.has(safeCurrentConvId)) {
            const coordId = findSwarmCoordinatorForWorker(safeCurrentConvId, subagentParentMap, tracker);
            if (coordId) {
              swarmRootId = coordId;
              const coordPath = resolveBrainSubpath(coordId, '.system_generated', 'logs', 'transcript.jsonl');
              const coordStat = coordPath ? safeStat(coordPath) : null;
              if (coordPath) recordTrackedPath(tracker, coordPath, coordStat);
              if (coordStat) {
                try {
                  const coordParsed = parseAntigravityEntry(
                    { id: coordId, logPath: coordPath, mtimeMs: coordStat.mtimeMs },
                    subagentParentMap,
                    lang,
                    tracker,
                  );
                  if (coordParsed) parsedSessions.unshift(coordParsed);
                } catch {}
              }
            }
          }

          const seenIds = new Set(parsedSessions.map((p) => p.id));
          const childEntries = [...subagentParentMap.entries()]
            .filter(([cid, info]) => info.parentId === swarmRootId && !seenIds.has(cid))
            .sort(([, a], [, b]) => Number(Boolean(a.killed)) - Number(Boolean(b.killed)))
            .slice(0, 32);

          for (const [cid, info] of childEntries) {
            const cPath = resolveBrainSubpath(cid, '.system_generated', 'logs', 'transcript.jsonl');
            const cStat = cPath ? safeStat(cPath) : null;
            if (cPath) recordTrackedPath(tracker, cPath, cStat);
            if (!cStat) {
              if (cPath && info.typeName === 'swarm' && !info.killed) {
                parsedSessions.push(buildPendingSwarmWorkerSession(cid, info, nowMs, lang));
              }
              continue;
            }
            try {
              const cp = parseAntigravityEntry(
                { id: cid, logPath: cPath, mtimeMs: cStat.mtimeMs },
                subagentParentMap,
                lang,
                tracker,
              );
              if (cp) parsedSessions.push(cp);
            } catch {}
          }
          return { sessions: parsedSessions, subagentParentMap, cliCallerConvId: safeCurrentConvId, currentSession: curParsed };
        }
      } catch {}
    }
    return { sessions: [], subagentParentMap, cliCallerConvId: safeCurrentConvId, currentSession: null };
  }

  const entries = [];
  for (const name of readdirSync(BRAIN_DIR)) {
    if (!isValidConversationId(name)) continue;
    const logPath = resolveBrainSubpath(name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!logPath) continue;
    const logStat = safeStat(logPath);
    recordTrackedPath(tracker, logPath, logStat);
    if (!logStat) continue;
    entries.push({ id: name, logPath, mtimeMs: logStat.mtimeMs });
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const picked = entries.slice(0, RECENT_SESSION_LIMIT);
  if (safeCurrentConvId && !picked.some((e) => e.id === safeCurrentConvId)) {
    const curPath = resolveBrainSubpath(safeCurrentConvId, '.system_generated', 'logs', 'transcript.jsonl');
    const curStat = curPath ? safeStat(curPath) : null;
    if (curPath) recordTrackedPath(tracker, curPath, curStat);
    if (curStat) {
      picked.unshift({ id: safeCurrentConvId, logPath: curPath, mtimeMs: curStat.mtimeMs });
    }
  }

  let cliCallerConvId = safeCurrentConvId || (picked[0]?.id ?? null);
  let currentSession = null;

  for (const entry of picked) {
    const parsed = parseAntigravityEntry(entry, subagentParentMap, lang, tracker);
    if (!parsed) continue;
    if (Object.values(parsed.cliUsed).some(Boolean)) cliCallerConvId = parsed.id;
    if (parsed.id === safeCurrentConvId) currentSession = parsed;
    parsedSessions.push(parsed);
  }

  // In 'all' scope, if active Swarm workers pushed their coordinator outside the top-N recent transcripts,
  // pull the coordinator in so parent-child Swarm grouping stays intact.
  const parsedIds = new Set(parsedSessions.map((p) => p.id));
  for (const p of [...parsedSessions]) {
    if (!p.swarmInfo && p.hasSwarmTools && !subagentParentMap.has(p.id)) {
      const coordId = findSwarmCoordinatorForWorker(p.id, subagentParentMap, tracker);
      if (coordId && !parsedIds.has(coordId)) {
        const coordPath = resolveBrainSubpath(coordId, '.system_generated', 'logs', 'transcript.jsonl');
        const coordStat = coordPath ? safeStat(coordPath) : null;
        if (coordPath) recordTrackedPath(tracker, coordPath, coordStat);
        if (coordStat) {
          try {
            const coordParsed = parseAntigravityEntry(
              { id: coordId, logPath: coordPath, mtimeMs: coordStat.mtimeMs },
              subagentParentMap,
              lang,
              tracker,
            );
            if (coordParsed) {
              parsedIds.add(coordId);
              parsedSessions.unshift(coordParsed);
            }
          } catch {}
        }
      }
    }
  }

  return { sessions: parsedSessions, subagentParentMap, cliCallerConvId, currentSession };
}

/** OpenAI Codex CLI */
function scanCodexSessions(nowMs, defaultParentId, timeWindow, lang, tracker = null) {
  const files = walkFiles(CODEX_SESSIONS_DIR, '.jsonl', 4, tracker);
  const filtered = timeWindow ? files.filter((f) => f.mtimeMs >= timeWindow.minMs && f.mtimeMs <= timeWindow.maxMs) : files;

  const agents = [];
  for (const f of filtered.slice(0, timeWindow ? 12 : 2)) {
    if (agents.length >= 2) break;
    const { mtimeMs, lines } = readJsonlSlices(f.full, tracker);
    if (!lines.length) continue;

    const fileTail = basename(f.full, '.jsonl').slice(-6);
    let sessionId = basename(f.full, '.jsonl').slice(-12);
    let modelName = 'Codex CLI';
    let userTask = '';
    let sessionCwd = '';
    let totalTokens = 0;
    let firstTsMs = mtimeMs;
    const history = [];

    for (const item of lines) {
      const ts = item.timestamp ? Date.parse(item.timestamp) : NaN;
      if (!isNaN(ts) && ts < firstTsMs) firstTsMs = ts;
      if (item.type === 'session_meta') {
        if (item.payload?.session_id) sessionId = item.payload.session_id.slice(0, 8);
        if (item.payload?.cwd) sessionCwd = String(item.payload.cwd);
      }
      if (item.type === 'event_msg' && item.payload?.type === 'thread_settings_applied' && item.payload?.thread_settings?.model) {
        modelName = String(item.payload.thread_settings.model);
      }
      if (item.type === 'event_msg' && item.payload?.type === 'token_count') {
        const info = item.payload?.info?.total_token_usage;
        if (info && typeof info.total_tokens === 'number') totalTokens = Math.max(totalTokens, info.total_tokens);
      }
      if (item.type === 'response_item' && item.payload?.type === 'message' && item.payload?.role === 'user') {
        const txt = item.payload?.content?.[0]?.text || '';
        if (txt && !userTask) userTask = txt.replace(/\s+/g, ' ').trim().slice(0, 88);
      }
      if (item.type === 'response_item' && (item.payload?.type === 'custom_tool_call' || item.payload?.type === 'function_call')) {
        const tName = item.payload.name || 'exec';
        const rawArg = typeof item.payload.input === 'string' ? item.payload.input : (typeof item.payload.arguments === 'string' ? item.payload.arguments : tName);
        const cmdPreview = rawArg.replace(/\s+/g, ' ').trim().slice(0, 56);
        const isPatch = /patch|write|edit/i.test(tName + ' ' + cmdPreview);
        history.push({
          time: fmtHMS(item.timestamp || mtimeMs),
          tool: tName,
          target: cmdPreview,
          summary: isPatch ? L(lang, 'Applying code patch.', 'Kod yaması uyguluyor.') : L(lang, 'Running terminal command.', 'Terminalde analiz/komut yürütüyor.'),
          tech: `${tName} → ${cmdPreview}`,
          stateKind: 'exec',
          humanStatus: isPatch ? L(lang, 'Patching', 'Yama yapıyor') : L(lang, 'CLI Running', 'CLI çalışıyor'),
        });
      }
    }

    if (!matchesCliCalls(timeWindow, firstTsMs, mtimeMs, sessionCwd)) continue;

    const isActive = (nowMs - mtimeMs) <= ACTIVE_WINDOW_MS;
    const lastAct = history[history.length - 1];
    agents.push({
      id: `codex-${sessionId}-${fileTail}`,
      name: agents.length === 0 ? 'OpenAI Codex CLI' : `Codex CLI #${agents.length + 1}`,
      modelBadge: modelName,
      role: L(lang, 'External CLI Subagent', 'Dış CLI Alt Ajanı'),
      provider: 'codex',
      providerLabel: 'Codex CLI',
      category: 'cli',
      status: isActive ? 'active' : 'idle',
      stateKind: isActive ? (lastAct?.stateKind || 'exec') : 'idle',
      humanStatus: isActive ? (lastAct?.humanStatus || L(lang, 'CLI Running', 'CLI çalışıyor')) : L(lang, 'Completed', 'Tamamlandı'),
      humanSummary: userTask || lastAct?.summary || L(lang, 'Codex CLI session completed.', 'Codex CLI oturumu tamamlandı.'),
      tool: lastAct?.tool || 'codex exec',
      target: lastAct?.target || `${L(lang, 'Session', 'Oturum')} ${sessionId}`,
      thinking: userTask ? `${L(lang, 'Task', 'Görev')}: "${userTask}"` : 'OpenAI Codex CLI.',
      tokens: totalTokens,
      elapsedSec: Math.max(5, Math.round((mtimeMs - firstTsMs) / 1000)),
      shirtColor: '#10b981',
      parentId: defaultParentId,
      parentName: 'Antigravity',
      propType: isActive ? 'terminal' : 'coffee',
      mtimeMs,
      history: history.slice(-3).length ? history.slice(-3) : [{ time: fmtHMS(mtimeMs), summary: userTask || 'Codex session', tech: `codex exec (${sessionId})` }],
    });
  }
  return agents;
}

/** GitHub Copilot CLI */
function scanCopilotSessions(nowMs, defaultParentId, timeWindow, lang, tracker = null) {
  const copilotStat = safeStat(COPILOT_SESSIONS_DIR);
  recordTrackedPath(tracker, COPILOT_SESSIONS_DIR, copilotStat);
  if (!copilotStat || !copilotStat.isDirectory()) return [];
  const sessions = [];
  try {
    for (const dirName of readdirSync(COPILOT_SESSIONS_DIR)) {
      if (dirName.startsWith('.')) continue;
      const evPath = join(COPILOT_SESSIONS_DIR, dirName, 'events.jsonl');
      const evStat = safeStat(evPath);
      recordTrackedPath(tracker, evPath, evStat);
      if (!evStat) continue;
      sessions.push({ id: dirName, evPath, mtimeMs: evStat.mtimeMs });
    }
  } catch {}

  sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const filtered = timeWindow ? sessions.filter((s) => s.mtimeMs >= timeWindow.minMs && s.mtimeMs <= timeWindow.maxMs) : sessions;

  const agents = [];
  for (const s of filtered.slice(0, timeWindow ? 12 : 2)) {
    if (agents.length >= 2) break;
    const { mtimeMs, lines } = readJsonlSlices(s.evPath, tracker);
    if (!lines.length) continue;

    let chosenModel = 'Copilot Auto';
    let userPrompt = '';
    let sessionCwd = '';
    let isShutdown = false;
    let firstTsMs = mtimeMs;
    let totalTokens = 0;
    const history = [];

    for (const ev of lines) {
      const ts = ev.timestamp ? Date.parse(ev.timestamp) : NaN;
      if (!isNaN(ts) && ts < firstTsMs) firstTsMs = ts;
      if (ev.type === 'session.start' && ev.data?.context?.cwd) sessionCwd = String(ev.data.context.cwd);
      if (ev.type === 'session.auto_mode_resolved' && ev.data?.chosenModel) chosenModel = ev.data.chosenModel;
      if (ev.type === 'user.message' && typeof ev.data?.content === 'string') {
        userPrompt = ev.data.content.replace(/\s+/g, ' ').trim().slice(0, 88);
        history.push({
          time: fmtHMS(ev.timestamp || mtimeMs),
          tool: 'copilot -p',
          target: userPrompt.slice(0, 48),
          summary: L(lang, `Task received: ${userPrompt.slice(0, 56)}`, `Görev alındı: ${userPrompt.slice(0, 56)}`),
          tech: `user.message → ${chosenModel}`,
        });
      }
      if (ev.type === 'tool.execution_start' || ev.type === 'tool.execution_complete') {
        const tName = ev.data?.toolName || ev.data?.name || 'view';
        history.push({
          time: fmtHMS(ev.timestamp || mtimeMs),
          tool: tName,
          target: userPrompt.slice(0, 42) || L(lang, 'code review', 'kod incelemesi'),
          summary: L(lang, `Copilot invoked tool (${tName})`, `Copilot aracı çalıştırdı (${tName})`),
          tech: `${ev.type} → ${tName}`,
        });
      }
      if (ev.type === 'session.usage_record') {
        const u = ev.data?.usage;
        if (u) {
          if (u.modelDisplayName) chosenModel = String(u.modelDisplayName);
          else if (u.model) chosenModel = String(u.model);
          totalTokens += (typeof u.inputTokens === 'number' ? u.inputTokens : 0) + (typeof u.outputTokens === 'number' ? u.outputTokens : 0);
        } else if (typeof ev.data?.totalTokens === 'number') {
          totalTokens += ev.data.totalTokens;
        }
      }
      if (ev.type === 'session.shutdown') isShutdown = true;
    }

    if (!matchesCliCalls(timeWindow, firstTsMs, mtimeMs, sessionCwd)) continue;

    const isActive = !isShutdown && (nowMs - mtimeMs) <= ACTIVE_WINDOW_MS;
    const lastAct = history[history.length - 1];
    agents.push({
      id: `copilot-${s.id.slice(0, 8)}`,
      name: agents.length === 0 ? 'GitHub Copilot CLI' : `Copilot CLI #${agents.length + 1}`,
      modelBadge: chosenModel,
      role: L(lang, 'External CLI Subagent', 'Dış CLI Alt Ajanı'),
      provider: 'copilot',
      providerLabel: 'Copilot CLI',
      category: 'cli',
      status: isActive ? 'active' : 'idle',
      stateKind: isActive ? 'plan' : 'idle',
      humanStatus: isActive ? L(lang, 'Reviewing', 'İnceliyor') : L(lang, 'Completed', 'Tamamlandı'),
      humanSummary: userPrompt || L(lang, 'GitHub Copilot CLI review completed.', 'GitHub Copilot CLI incelemesi tamamlandı.'),
      tool: lastAct?.tool || 'copilot -sp',
      target: lastAct?.target || chosenModel,
      thinking: userPrompt ? `${L(lang, 'Review task', 'İnceleme görevi')}: "${userPrompt}"` : 'GitHub Copilot CLI.',
      tokens: totalTokens,
      elapsedSec: Math.max(4, Math.round((mtimeMs - firstTsMs) / 1000)),
      shirtColor: '#8b5cf6',
      parentId: defaultParentId,
      parentName: 'Antigravity',
      propType: isActive ? 'shield' : 'coffee',
      mtimeMs,
      history: history.slice(-3).length ? history.slice(-3) : [{ time: fmtHMS(mtimeMs), summary: userPrompt || 'Copilot CLI', tech: `copilot (${chosenModel})` }],
    });
  }
  return agents;
}

/** Claude Code CLI (~/.claude/projects/<encoded-project>/<session>.jsonl) */
function scanClaudeCodeSessions(nowMs, defaultParentId, timeWindow, lang, tracker = null) {
  const files = walkFiles(CLAUDE_PROJECTS_DIR, '.jsonl', 3, tracker);
  const filtered = timeWindow ? files.filter((f) => f.mtimeMs >= timeWindow.minMs && f.mtimeMs <= timeWindow.maxMs) : files;

  const agents = [];
  for (const f of filtered.slice(0, timeWindow ? 12 : 2)) {
    if (agents.length >= 2) break;
    const { mtimeMs, lines } = readJsonlSlices(f.full, tracker);
    if (!lines.length) continue;

    const sid = basename(f.full, '.jsonl').slice(0, 8);
    let modelName = 'Claude Code';
    let userPrompt = '';
    let sessionCwd = '';
    let totalTokens = 0;
    let firstTsMs = mtimeMs;
    const history = [];

    for (const ev of lines) {
      const ts = ev.timestamp ? Date.parse(ev.timestamp) : NaN;
      if (!isNaN(ts) && ts < firstTsMs) firstTsMs = ts;
      if (!sessionCwd && typeof ev.cwd === 'string' && ev.cwd) sessionCwd = ev.cwd;

      if (ev.type === 'user' && ev.message?.content) {
        const c = ev.message.content;
        const txt = typeof c === 'string' ? c : (Array.isArray(c) ? c.find((x) => x?.type === 'text')?.text || '' : '');
        if (txt && !userPrompt) userPrompt = txt.replace(/\s+/g, ' ').trim().slice(0, 88);
      }
      if (ev.type === 'assistant' && ev.message) {
        if (ev.message.model) modelName = String(ev.message.model);
        const u = ev.message.usage;
        if (u) {
          totalTokens += (typeof u.input_tokens === 'number' ? u.input_tokens : 0) + (typeof u.output_tokens === 'number' ? u.output_tokens : 0);
        }
        if (Array.isArray(ev.message.content)) {
          for (const block of ev.message.content) {
            if (block?.type === 'tool_use' && block.name) {
              const desc = describeToolAction(block.name, block.input, lang);
              history.push({
                time: fmtHMS(ev.timestamp || mtimeMs),
                tool: block.name,
                target: desc.techTarget,
                summary: desc.humanSummary,
                tech: `${block.name} → ${desc.techTarget}`,
                stateKind: desc.stateKind,
                humanStatus: desc.humanStatus,
              });
            }
          }
        }
      }
    }

    if (!matchesCliCalls(timeWindow, firstTsMs, mtimeMs, sessionCwd)) continue;

    const isActive = (nowMs - mtimeMs) <= ACTIVE_WINDOW_MS;
    const lastAct = history[history.length - 1];
    agents.push({
      id: `claude-code-${sid}`,
      name: agents.length === 0 ? 'Claude Code CLI' : `Claude Code #${agents.length + 1}`,
      modelBadge: modelName,
      role: L(lang, 'External CLI Subagent', 'Dış CLI Alt Ajanı'),
      provider: 'claude-code',
      providerLabel: 'Claude Code',
      category: 'cli',
      status: isActive ? 'active' : 'idle',
      stateKind: isActive ? (lastAct?.stateKind || 'exec') : 'idle',
      humanStatus: isActive ? (lastAct?.humanStatus || L(lang, 'Coding', 'Kod yazıyor')) : L(lang, 'Completed', 'Tamamlandı'),
      humanSummary: userPrompt || lastAct?.summary || L(lang, 'Claude Code session completed.', 'Claude Code oturumu tamamlandı.'),
      tool: lastAct?.tool || 'claude',
      target: lastAct?.target || modelName,
      thinking: userPrompt ? `${L(lang, 'Task', 'Görev')}: "${userPrompt}"` : 'Claude Code CLI.',
      tokens: totalTokens,
      elapsedSec: Math.max(4, Math.round((mtimeMs - firstTsMs) / 1000)),
      shirtColor: '#f97316',
      parentId: defaultParentId,
      parentName: 'Antigravity',
      propType: isActive ? 'plant' : 'coffee',
      mtimeMs,
      history: history.slice(-3).length ? history.slice(-3) : [{ time: fmtHMS(mtimeMs), summary: userPrompt || 'Claude Code', tech: modelName }],
    });
  }
  return agents;
}

/** OpenCode CLI (v2 SQLite opencode.db via built-in node:sqlite + v1 JSON fallback) */
function scanOpenCodeSessions(nowMs, defaultParentId, timeWindow, lang, tracker = null) {
  const agents = [];
  for (const baseDir of OPENCODE_DIRS) {
    const baseStat = safeStat(baseDir);
    recordTrackedPath(tracker, baseDir, baseStat);
    if (!baseStat || !baseStat.isDirectory()) continue;

    // v2 SQLite
    const dbPath = join(baseDir, 'opencode.db');
    const dbStat = DatabaseSync ? safeStat(dbPath) : null;
    if (DatabaseSync) recordTrackedPath(tracker, dbPath, dbStat);
    if (DatabaseSync && dbStat) {
      const walPath = `${dbPath}-wal`;
      const walStat = safeStat(walPath);
      recordTrackedPath(tracker, walPath, walStat);
      const walMtimeMs = walStat ? walStat.mtimeMs : 0;
      const walSize = walStat ? walStat.size : -1;
      let db = null;
      try {
        const dbMtime = dbStat.mtimeMs;
        if (!timeWindow || (dbMtime >= timeWindow.minMs && dbMtime <= timeWindow.maxMs)) {
          let rows;
          const cached = getBoundedCache(opencodeSqliteCache, dbPath);
          if (
            cached &&
            cached.dbMtimeMs === dbStat.mtimeMs &&
            cached.dbSize === dbStat.size &&
            cached.walMtimeMs === walMtimeMs &&
            cached.walSize === walSize
          ) {
            rows = cached.rows;
          } else {
            db = new DatabaseSync(dbPath, { readOnly: true });
            const rawRows = db.prepare('SELECT id, title, time_updated, time_created FROM session ORDER BY time_updated DESC LIMIT 2').all();
            rows = rawRows.map((row) => ({
              id: row.id,
              title: row.title,
              time_updated: row.time_updated,
              time_created: row.time_created,
            }));
            try { db.close(); } catch {}
            db = null;
            const postBaseStat = safeStat(baseDir);
            const postDbStat = safeStat(dbPath);
            const postWalStat = safeStat(walPath);
            recordTrackedPath(tracker, baseDir, postBaseStat);
            recordTrackedPath(tracker, dbPath, postDbStat);
            recordTrackedPath(tracker, walPath, postWalStat);
            if (postDbStat) {
              setBoundedCache(
                opencodeSqliteCache,
                dbPath,
                {
                  dbMtimeMs: postDbStat.mtimeMs,
                  dbSize: postDbStat.size,
                  walMtimeMs: postWalStat ? postWalStat.mtimeMs : 0,
                  walSize: postWalStat ? postWalStat.size : -1,
                  rows,
                },
                SQLITE_CACHE_MAX_ENTRIES,
              );
            }
          }
          for (const row of rows) {
            const updatedMs = Number(row.time_updated || dbMtime);
            const createdMs = Number(row.time_created || updatedMs);
            if (timeWindow && (updatedMs < timeWindow.minMs || updatedMs > timeWindow.maxMs)) continue;
            const isActive = (nowMs - updatedMs) <= ACTIVE_WINDOW_MS;
            const title = String(row.title || L(lang, 'OpenCode session', 'OpenCode oturumu')).slice(0, 88);
            agents.push({
              id: `opencode-${String(row.id || '').slice(0, 8)}`,
              name: agents.length === 0 ? 'OpenCode CLI' : `OpenCode #${agents.length + 1}`,
              modelBadge: 'OpenCode',
              role: L(lang, 'External CLI Subagent', 'Dış CLI Alt Ajanı'),
              provider: 'opencode',
              providerLabel: 'OpenCode',
              category: 'cli',
              status: isActive ? 'active' : 'idle',
              stateKind: isActive ? 'exec' : 'idle',
              humanStatus: isActive ? L(lang, 'CLI Running', 'CLI çalışıyor') : L(lang, 'Completed', 'Tamamlandı'),
              humanSummary: title,
              tool: 'opencode',
              target: String(row.id || '').slice(0, 12),
              thinking: title,
              tokens: 0,
              elapsedSec: Math.max(4, Math.round((updatedMs - createdMs) / 1000)),
              shirtColor: '#ec4899',
              parentId: defaultParentId,
              parentName: 'Antigravity',
              propType: isActive ? 'terminal' : 'coffee',
              mtimeMs: updatedMs,
              history: [{ time: fmtHMS(updatedMs), summary: title, tech: 'opencode.db' }],
            });
          }
        }
      } catch {} finally {
        try { db?.close(); } catch {}
      }
      if (agents.length > 0) return agents;
    } else if (DatabaseSync) {
      opencodeSqliteCache.delete(dbPath);
    }

    // v1 JSON fallback
    const jsonFiles = walkFiles(join(baseDir, 'storage'), '.json', 4, tracker);
    const filtered = timeWindow ? jsonFiles.filter((f) => f.mtimeMs >= timeWindow.minMs && f.mtimeMs <= timeWindow.maxMs) : jsonFiles;
    for (const f of filtered.slice(0, 2)) {
      try {
        const parsed = readCachedJsonFile(f.full, tracker);
        if (!parsed.exists || !parsed.data || typeof parsed.data !== 'object') continue;
        const obj = parsed.data;
        const sid = String(obj.id || basename(f.full, '.json')).slice(0, 8);
        const title = String(obj.title || obj.summary || L(lang, 'OpenCode session', 'OpenCode oturumu')).slice(0, 88);
        const isActive = (nowMs - f.mtimeMs) <= ACTIVE_WINDOW_MS;
        agents.push({
          id: `opencode-${sid}`,
          name: agents.length === 0 ? 'OpenCode CLI' : `OpenCode #${agents.length + 1}`,
          modelBadge: String(obj.model || 'OpenCode'),
          role: L(lang, 'External CLI Subagent', 'Dış CLI Alt Ajanı'),
          provider: 'opencode',
          providerLabel: 'OpenCode',
          category: 'cli',
          status: isActive ? 'active' : 'idle',
          stateKind: isActive ? 'exec' : 'idle',
          humanStatus: isActive ? L(lang, 'CLI Running', 'CLI çalışıyor') : L(lang, 'Completed', 'Tamamlandı'),
          humanSummary: title,
          tool: 'opencode',
          target: sid,
          thinking: title,
          tokens: 0,
          elapsedSec: 10,
          shirtColor: '#ec4899',
          parentId: defaultParentId,
          parentName: 'Antigravity',
          propType: isActive ? 'terminal' : 'coffee',
          mtimeMs: f.mtimeMs,
          history: [{ time: fmtHMS(f.mtimeMs), summary: title, tech: 'opencode' }],
        });
      } catch {}
    }
    if (agents.length > 0) return agents;
  }
  return agents;
}

/** DeepSeek CLI / Harness */
function scanDeepSeekSessions(nowMs, defaultParentId, timeWindow, lang, tracker = null) {
  const allFiles = [];
  for (const dir of DEEPSEEK_DIRS) {
    allFiles.push(...walkFiles(dir, '.jsonl', 3, tracker));
  }
  allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const filtered = timeWindow ? allFiles.filter((f) => f.mtimeMs >= timeWindow.minMs && f.mtimeMs <= timeWindow.maxMs) : allFiles;

  const agents = [];
  for (const f of filtered.slice(0, 2)) {
    const { mtimeMs, lines } = readJsonlSlices(f.full, tracker);
    if (!lines.length) continue;

    const sid = basename(f.full, '.jsonl').slice(-8);
    let modelName = 'DeepSeek';
    let userPrompt = '';
    let totalTokens = 0;
    const history = [];

    for (const ev of lines) {
      if (ev.model) modelName = String(ev.model);
      if ((ev.role === 'user' || ev.type === 'user') && typeof ev.content === 'string' && !userPrompt) {
        userPrompt = ev.content.replace(/\s+/g, ' ').trim().slice(0, 88);
      }
      if (ev.usage && typeof ev.usage.total_tokens === 'number') {
        totalTokens += ev.usage.total_tokens;
      }
      if (Array.isArray(ev.tool_calls)) {
        for (const tc of ev.tool_calls) {
          const tName = tc?.function?.name || tc?.name || 'tool';
          history.push({
            time: fmtHMS(ev.timestamp || mtimeMs),
            tool: tName,
            target: tName,
            summary: L(lang, `DeepSeek called ${tName}.`, `DeepSeek aracı çalıştırdı (${tName}).`),
            tech: `deepseek → ${tName}`,
          });
        }
      }
    }

    const isActive = (nowMs - mtimeMs) <= ACTIVE_WINDOW_MS;
    const lastAct = history[history.length - 1];
    agents.push({
      id: `deepseek-${sid}`,
      name: agents.length === 0 ? 'DeepSeek CLI' : `DeepSeek CLI #${agents.length + 1}`,
      modelBadge: modelName,
      role: L(lang, 'External CLI Subagent', 'Dış CLI Alt Ajanı'),
      provider: 'deepseek',
      providerLabel: 'DeepSeek CLI',
      category: 'cli',
      status: isActive ? 'active' : 'idle',
      stateKind: isActive ? 'exec' : 'idle',
      humanStatus: isActive ? L(lang, 'CLI Running', 'CLI çalışıyor') : L(lang, 'Completed', 'Tamamlandı'),
      humanSummary: userPrompt || L(lang, 'DeepSeek CLI session completed.', 'DeepSeek CLI oturumu tamamlandı.'),
      tool: lastAct?.tool || 'deepseek',
      target: lastAct?.target || modelName,
      thinking: userPrompt ? `${L(lang, 'Task', 'Görev')}: "${userPrompt}"` : 'DeepSeek CLI.',
      tokens: totalTokens,
      elapsedSec: 10,
      shirtColor: '#3b82f6',
      parentId: defaultParentId,
      parentName: 'Antigravity',
      propType: isActive ? 'terminal' : 'coffee',
      mtimeMs,
      history: history.slice(-3).length ? history.slice(-3) : [{ time: fmtHMS(mtimeMs), summary: userPrompt || 'DeepSeek CLI', tech: modelName }],
    });
  }
  return agents;
}

/**
 * Optional, strictly read-only, fail-open reader for sister plugin `antigravity-quota-guard`.
 * Returns `{ installed: false, ... }` with minimal overhead if not present.
 */
function readQuotaGuardStatus(tracker = null) {
  const empty = {
    installed: false,
    hasStats: false,
    enabled: false,
    observeOnly: false,
    mode: null,
    version: null,
    configExists: false,
    thresholds: null,
    searchGuard: null,
    stats: null,
    updatedAt: null,
  };

  try {
    const pluginFile = readCachedJsonFile(QUOTA_GUARD_PLUGIN_JSON, tracker);
    const configFile = readCachedJsonFile(QUOTA_GUARD_CONFIG_PATH, tracker);
    const statsFile = readCachedJsonFile(QUOTA_GUARD_STATS_PATH, tracker);
    const pluginExists = pluginFile.exists;
    const configExists = configFile.exists;
    const statsExists = statsFile.exists;
    if (!pluginExists && !configExists && !statsExists) return empty;

    let version = null;
    if (pluginExists) {
      const meta = pluginFile.data;
      if (meta && typeof meta.version === 'string') version = meta.version;
    }

    // Mirror antigravity-quota-guard v0.4.0 DEFAULT_CONFIG defaults when agy-guard.json is absent.
    const cfg = {
      enabled: true,
      observeOnly: false,
      mode: 'balanced',
      contextWarnTokens: 100_000,
      sessionWarnUncachedTokens: 500_000,
      dailyUncachedBudgetTokens: 0,
      weeklyUncachedBudgetTokens: 0,
      idleColdCacheWarnMinutes: 20,
      commandOverwrite: false,
      hardLoopLimit: 0,
      searchGuard: {
        enabled: true,
        observeOnly: true,
      },
    };

    const toNonNegIntOrKeep = (val, fallback) =>
      typeof val === 'number' && Number.isFinite(val) && val >= 0 ? Math.trunc(val) : fallback;

    if (configExists) {
      const raw = configFile.data;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        if (typeof raw.enabled === 'boolean') cfg.enabled = raw.enabled;
        if (typeof raw.observeOnly === 'boolean') cfg.observeOnly = raw.observeOnly;
        if (typeof raw.mode === 'string' && raw.mode.trim()) cfg.mode = raw.mode.trim();
        cfg.contextWarnTokens = toNonNegIntOrKeep(raw.contextWarnTokens, cfg.contextWarnTokens);
        cfg.sessionWarnUncachedTokens = toNonNegIntOrKeep(raw.sessionWarnUncachedTokens, cfg.sessionWarnUncachedTokens);
        cfg.dailyUncachedBudgetTokens = toNonNegIntOrKeep(raw.dailyUncachedBudgetTokens, cfg.dailyUncachedBudgetTokens);
        cfg.weeklyUncachedBudgetTokens = toNonNegIntOrKeep(raw.weeklyUncachedBudgetTokens, cfg.weeklyUncachedBudgetTokens);
        cfg.idleColdCacheWarnMinutes = toNonNegIntOrKeep(raw.idleColdCacheWarnMinutes, cfg.idleColdCacheWarnMinutes);
        if (typeof raw.commandOverwrite === 'boolean') cfg.commandOverwrite = raw.commandOverwrite;
        cfg.hardLoopLimit = toNonNegIntOrKeep(raw.hardLoopLimit, cfg.hardLoopLimit);
        if (raw.searchGuard && typeof raw.searchGuard === 'object' && !Array.isArray(raw.searchGuard)) {
          if (typeof raw.searchGuard.enabled === 'boolean') cfg.searchGuard.enabled = raw.searchGuard.enabled;
          if (typeof raw.searchGuard.observeOnly === 'boolean') cfg.searchGuard.observeOnly = raw.searchGuard.observeOnly;
        }
      }
    }

    const toInt = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0);
    let stats = null;
    let updatedAt = null;
    if (statsExists) {
      const rawStats = statsFile.data;
      if (rawStats && typeof rawStats === 'object' && rawStats.totals && typeof rawStats.totals === 'object') {
        const t = rawStats.totals;
        stats = {
          hookInvocations: toInt(t.hookInvocations),
          observeOnlyEvents: toInt(t.observeOnlyEvents),
          duplicateReadsBlocked: toInt(t.duplicateReadsBlocked),
          duplicateReadsObserved: toInt(t.duplicateReadsObserved),
          duplicateReadOverrides: toInt(t.duplicateReadOverrides),
          estSavedReadTokens: toInt(t.estSavedReadTokens),
          estObservedReadTokens: toInt(t.estObservedReadTokens),
          duplicateSearchesObserved: toInt(t.duplicateSearchesObserved),
          duplicateSearchesBlocked: toInt(t.duplicateSearchesBlocked),
          duplicateSearchOverrides: toInt(t.duplicateSearchOverrides),
          commandOverwritesApplied: toInt(t.commandOverwritesApplied),
          commandOverwritesObserved: toInt(t.commandOverwritesObserved),
          swarmGatesPrompted: toInt(t.swarmGatesPrompted),
          swarmGatesObserved: toInt(t.swarmGatesObserved),
          contextWarnings: toInt(t.contextWarnings),
          sessionBudgetWarnings: toInt(t.sessionBudgetWarnings),
          idleColdCacheWarnings: toInt(t.idleColdCacheWarnings),
          swapAlerts: toInt(t.swapAlerts),
          loopWarnings: toInt(t.loopWarnings),
          loopTerminations: toInt(t.loopTerminations),
          loopTerminationsObserved: toInt(t.loopTerminationsObserved),
          telemetryGapEvents: toInt(t.telemetryGapEvents),
          telemetryGapBytes: toInt(t.telemetryGapBytes),
        };
        if (typeof rawStats.lastEventAt === 'string') updatedAt = rawStats.lastEventAt;
        else if (typeof rawStats.firstEventAt === 'string') updatedAt = rawStats.firstEventAt;
      }
    }

    return {
      installed: pluginExists,
      hasStats: Boolean(stats),
      enabled: cfg.enabled,
      observeOnly: cfg.observeOnly || cfg.mode === 'observe',
      mode: cfg.mode,
      version,
      configExists,
      thresholds: {
        contextWarnTokens: cfg.contextWarnTokens,
        sessionWarnUncachedTokens: cfg.sessionWarnUncachedTokens,
        dailyUncachedBudgetTokens: cfg.dailyUncachedBudgetTokens,
        weeklyUncachedBudgetTokens: cfg.weeklyUncachedBudgetTokens,
        idleColdCacheWarnMinutes: cfg.idleColdCacheWarnMinutes,
        commandOverwrite: cfg.commandOverwrite,
        hardLoopLimit: cfg.hardLoopLimit,
      },
      searchGuard: {
        enabled: cfg.searchGuard.enabled,
        observeOnly: cfg.searchGuard.observeOnly,
      },
      stats,
      updatedAt,
    };
  } catch {
    return empty;
  }
}

function buildLiveSnapshotInternal(currentConvId, scope = 'current', lang = 'en', tracker = null, nowMs = Date.now()) {
  const safeConvId = isValidConversationId(currentConvId) ? currentConvId : '';
  const effectiveLang = lang === 'tr' ? 'tr' : 'en';
  const effectiveScope = scope === 'all' || !safeConvId ? 'all' : 'current';
  const { sessions, subagentParentMap, cliCallerConvId, currentSession } = scanAntigravitySessions(
    nowMs,
    safeConvId,
    effectiveScope,
    effectiveLang,
    tracker,
  );

  const agents = [];
  const feed = [];
  let leadOrchId = null;

  for (const s of sessions) {
    const subInfo = subagentParentMap.get(s.id);
    const isSubagent = Boolean(subInfo);
    const isSwarmWorker = isSubagent && subInfo.typeName === 'swarm';
    const isSwarmCoord = Boolean(s.swarmInfo && s.swarmInfo.workerCount > 0);
    const isKilledWorker = Boolean(isSwarmWorker && subInfo.killed);
    const effectiveModel = s.selectedModel || (isSwarmWorker ? subInfo.model : null);
    const style = classifyModelStyle(effectiveModel);
    const isActive = !isKilledWorker && ((nowMs - s.mtimeMs) <= ACTIVE_WINDOW_MS || s.id === safeConvId);
    const lastHist = s.history[s.history.length - 1];

    const category = isSubagent
      ? 'swarm'
      : (style.isOrch || isSwarmCoord || !subInfo ? (isActive || isSwarmCoord || sessions.indexOf(s) < 2 ? 'orchestrator' : 'idle') : 'swarm');

    if (category === 'orchestrator' && !leadOrchId) leadOrchId = s.id;

    let stateKind = isActive ? (lastHist?.stateKind || 'plan') : 'idle';
    let humanStatus = isKilledWorker
      ? L(effectiveLang, 'Stopped', 'Sonlandırıldı')
      : (isActive
          ? (lastHist?.humanStatus || L(effectiveLang, 'Planning', 'Planlıyor'))
          : L(effectiveLang, 'Coffee break', 'Kahve molasında'));
    if (isActive && style.isOrch && s.inExecPhase) {
      stateKind = 'handoff';
      humanStatus = L(effectiveLang, 'Handed off (Hydrogen)', 'Devretti (Hydrogen)');
    }

    const shortId = s.id.slice(0, 6);
    const displayName = isSubagent
      ? `${subInfo.role} (${shortId})`
      : `${style.shortModel}${s.id === safeConvId ? L(effectiveLang, ' · This Chat', ' · Bu Sohbet') : ` (${shortId})`}`;

    const humanSummary = isKilledWorker
      ? L(effectiveLang, 'Swarm worker terminated.', 'Swarm çalışanı sonlandırıldı.')
      : (isActive
          ? (lastHist?.summary || (s.latestPrompt ? L(effectiveLang, `Working on "${s.latestPrompt}"`, `"${s.latestPrompt}" üzerinde çalışıyor`) : L(effectiveLang, 'Active session', 'Aktif oturum')))
          : (s.latestPrompt ? L(effectiveLang, `Last topic: "${s.latestPrompt}"`, `Son konu: "${s.latestPrompt}"`) : L(effectiveLang, 'Waiting for next task.', 'Yeni görev bekliyor.')));

    const roleLabel = isSwarmWorker
      ? (subInfo.memberRole === 'worker' ? L(effectiveLang, 'Swarm Worker', 'Swarm Çalışanı') : subInfo.memberRole)
      : (isSubagent
          ? `${L(effectiveLang, 'Subagent', 'Alt Ajan')} (${subInfo.typeName})`
          : (isSwarmCoord
              ? L(effectiveLang, 'Swarm Coordinator', 'Swarm Koordinatörü')
              : (style.isOrch ? 'Orchestrator' : L(effectiveLang, 'Main Agent', 'Ana Ajan'))));

    const handoffNote = isSwarmCoord
      ? `${s.swarmInfo.title ? `${s.swarmInfo.title} · ` : ''}${L(effectiveLang, `${s.swarmInfo.activeWorkerCount} swarm worker${s.swarmInfo.activeWorkerCount === 1 ? '' : 's'}`, `${s.swarmInfo.activeWorkerCount} swarm çalışanı`)}`
      : (style.isOrch
          ? (s.inExecPhase
              ? L(effectiveLang, 'Phase 2 → Execution running on Hydrogen', 'Aşama 2 → Uygulama Hydrogen modelinde')
              : L(effectiveLang, 'Phase 1 → Planning & codebase analysis', 'Aşama 1 → Planlama ve analiz fazı'))
          : (s.firstPrompt ? `${L(effectiveLang, 'Topic', 'Konu')}: ${s.firstPrompt.slice(0, 56)}` : ''));

    agents.push({
      id: s.id,
      conversationId: s.id,
      name: displayName,
      modelBadge: style.badge,
      role: roleLabel,
      provider: 'antigravity',
      providerLabel: 'Antigravity',
      category: isActive || isSwarmCoord ? category : (isSubagent ? 'swarm' : 'idle'),
      status: isActive ? 'active' : 'idle',
      stateKind,
      humanStatus,
      humanSummary,
      handoffNote,
      tool: lastHist?.tool || (isActive ? 'thinking' : 'idle'),
      target: lastHist?.target || (s.latestPrompt ? s.latestPrompt.slice(0, 48) : L(effectiveLang, 'Ready', 'Hazır')),
      thinking: s.latestThinking || (s.latestPrompt ? `${L(effectiveLang, 'Request', 'İstek')}: "${s.latestPrompt}"` : L(effectiveLang, 'Waiting for message.', 'Yeni mesaj bekleniyor.')),
      tokens: s.totalTokens,
      contextWindow: s.contextWindow,
      elapsedSec: Math.max(1, Math.round((s.lastTsMs - s.firstTsMs) / 1000)),
      shirtColor: style.shirt,
      parentId: subInfo ? subInfo.parentId : null,
      parentName: subInfo
        ? (isSwarmWorker ? L(effectiveLang, 'Swarm Coord', 'Koordinatör') : `${L(effectiveLang, 'Chat', 'Oturum')} ${subInfo.parentId.slice(0, 6)}`)
        : null,
      propType: isActive ? (lastHist?.propType || (category === 'orchestrator' ? 'board' : 'plant')) : 'coffee',
      mtimeMs: s.mtimeMs,
      history: s.history.slice(-3).length ? s.history.slice(-3) : [{ time: fmtHMS(s.mtimeMs), summary: humanSummary, tech: style.badge }],
    });

    for (const h of s.history.slice(-2)) {
      feed.push({
        time: h.time,
        mtimeMs: s.mtimeMs,
        agentId: s.id,
        agentName: displayName,
        stateKind: h.stateKind || stateKind,
        summary: h.summary,
        tech: h.tech,
      });
    }
  }

  const effectiveParentId = cliCallerConvId || leadOrchId || (agents[0]?.id ?? null);
  const parentAgent = agents.find((a) => a.id === effectiveParentId);
  const parentDisplay = parentAgent ? parentAgent.name.split(' ')[0] : 'Antigravity';

  const cliAgents = [];
  if (effectiveScope === 'current') {
    const baseMaxMs = currentSession ? Math.max(currentSession.lastTsMs, nowMs) + 120000 : nowMs + 120000;
    const makeCliWin = (key) => {
      if (!currentSession) return null;
      const calls = currentSession.cliCalls?.[key] || [];
      const minMs = calls.length
        ? Math.min(...calls.map((c) => c.tsMs)) - 5000
        : currentSession.firstTsMs - 5000;
      return { minMs, maxMs: baseMaxMs, calls };
    };
    const cu = currentSession?.cliUsed || {};
    if (cu.codex) cliAgents.push(...scanCodexSessions(nowMs, effectiveParentId, makeCliWin('codex'), effectiveLang, tracker));
    if (cu.copilot) cliAgents.push(...scanCopilotSessions(nowMs, effectiveParentId, makeCliWin('copilot'), effectiveLang, tracker));
    if (cu.claudeCode) cliAgents.push(...scanClaudeCodeSessions(nowMs, effectiveParentId, makeCliWin('claudeCode'), effectiveLang, tracker));
    if (cu.opencode) cliAgents.push(...scanOpenCodeSessions(nowMs, effectiveParentId, makeCliWin('opencode'), effectiveLang, tracker));
    if (cu.deepseek) cliAgents.push(...scanDeepSeekSessions(nowMs, effectiveParentId, makeCliWin('deepseek'), effectiveLang, tracker));
  } else {
    cliAgents.push(
      ...scanCodexSessions(nowMs, effectiveParentId, null, effectiveLang, tracker),
      ...scanCopilotSessions(nowMs, effectiveParentId, null, effectiveLang, tracker),
      ...scanClaudeCodeSessions(nowMs, effectiveParentId, null, effectiveLang, tracker),
      ...scanOpenCodeSessions(nowMs, effectiveParentId, null, effectiveLang, tracker),
      ...scanDeepSeekSessions(nowMs, effectiveParentId, null, effectiveLang, tracker),
    );
  }

  for (const ca of cliAgents) {
    ca.parentName = parentDisplay;
    agents.push(ca);
    for (const h of ca.history.slice(-2)) {
      feed.push({
        time: h.time,
        mtimeMs: ca.mtimeMs,
        agentId: ca.id,
        agentName: ca.name,
        stateKind: ca.stateKind,
        summary: h.summary,
        tech: h.tech,
      });
    }
  }

  feed.sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.time.localeCompare(a.time));

  const quotaGuard = readQuotaGuardStatus(tracker);
  const qgEtag = quotaGuard.installed || quotaGuard.hasStats
    ? `|qg:${quotaGuard.enabled ? 1 : 0}:${quotaGuard.observeOnly ? 1 : 0}:${quotaGuard.mode || ''}:${quotaGuard.version || ''}:${quotaGuard.thresholds?.idleColdCacheWarnMinutes || 0}:${quotaGuard.thresholds?.dailyUncachedBudgetTokens || 0}:${quotaGuard.thresholds?.weeklyUncachedBudgetTokens || 0}:${quotaGuard.searchGuard?.enabled ? 1 : 0}:${quotaGuard.searchGuard?.observeOnly ? 1 : 0}:${quotaGuard.stats?.hookInvocations || 0}:${quotaGuard.stats?.duplicateSearchesObserved || 0}:${quotaGuard.stats?.duplicateSearchesBlocked || 0}:${quotaGuard.stats?.idleColdCacheWarnings || 0}:${quotaGuard.updatedAt || ''}`
    : '|qg:0';

  const etag = `${effectiveScope}|${effectiveLang}|` + agents
    .map((a) => `${a.id}:${Math.floor(a.mtimeMs)}:${a.tokens}:${a.contextWindow?.used || 0}:${a.contextWindow?.swapCount || 0}:${a.contextWindow?.lastSwap?.kind || ''}:${a.stateKind}`)
    .join('|') + qgEtag;

  let activeExpiryMs = Infinity;
  for (const agent of agents) {
    if (agent.status === 'active' && !(agent.provider === 'antigravity' && agent.id === safeConvId)) {
      const expiry = agent.mtimeMs + ACTIVE_WINDOW_MS;
      if (expiry < activeExpiryMs) activeExpiryMs = expiry;
    }
  }

  return {
    snapshot: {
      timestamp: new Date(nowMs).toISOString(),
      scope: effectiveScope,
      lang: effectiveLang,
      currentConversationId: safeConvId || null,
      leadOrchId: leadOrchId || (agents[0]?.id ?? null),
      agents,
      feed: feed.slice(0, 14),
      quotaGuard,
      etag,
    },
    activeExpiryMs,
  };
}

export function buildLiveSnapshot(currentConvId, scope = 'current', lang = 'en') {
  return buildLiveSnapshotInternal(currentConvId, scope, lang, null).snapshot;
}

const app = new SidecarApp();

app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));

export function handleStateRequest(data = {}) {
  const rawConvId = data?.conversationId || app.config?.conversationId || '';
  const convId = isValidConversationId(rawConvId) ? rawConvId : '';
  const scope = data?.scope === 'all' ? 'all' : 'current';
  const lang = data?.lang === 'tr' ? 'tr' : 'en';
  const cacheKey = `${convId}\0${scope}\0${lang}`;
  const nowMs = Date.now();
  const cached = getBoundedCache(snapshotCache, cacheKey);

  if (cached && nowMs < cached.activeExpiryMs && isTrackedFingerprintValid(cached.tracked)) {
    if (data?.etag && data.etag === cached.etag) {
      return { unchanged: true, etag: cached.etag };
    }
    return {
      ...cached.snapshot,
      timestamp: new Date(nowMs).toISOString(),
    };
  }

  const tracker = new Map();
  const { snapshot, activeExpiryMs } = buildLiveSnapshotInternal(convId, scope, lang, tracker, nowMs);
  setBoundedCache(
    snapshotCache,
    cacheKey,
    {
      snapshot,
      etag: snapshot.etag,
      tracked: [...tracker.entries()],
      activeExpiryMs,
    },
    SNAPSHOT_CACHE_MAX_ENTRIES,
  );

  if (data?.etag && data.etag === snapshot.etag) {
    return { unchanged: true, etag: snapshot.etag };
  }
  return snapshot;
}

app.api('/api/state', handleStateRequest, 'GET');

app.run();
