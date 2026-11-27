#!/usr/bin/env node
// agent-stall-watch: one watcher per Claude Code session.
//
// It reads the session's agent transcripts, its background task output files and its scratchpad,
// and exits with ONE line when the agent chain needs the main session:
//   STALL open-call   an agent has had a tool call open past the limit (held prompt or hang)
//   STALL waiting     an idle agent says it is waiting, and what it waits on has ended or
//                     nothing has moved for --quiet-minutes
//   DONE              nothing open, nothing moving, nobody waiting: the watch is over
//   IMPASSE           the same stall came back after it was reported, or every waiting agent
//                     waits on the user
//   ALREADY           a watcher for this session is already running
// Run it with the Bash tool's run_in_background, so its one line arrives as one notice.
//
// Node built-ins only. It never deletes anything. The only file it writes is its own state file
// in the session scratchpad.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const STATE_NAME = "agent-stall-watch.state.json";
const MIN = 60_000;
const HOUR = 60 * MIN;
const TAIL_START = 1 << 20; // read the last 1 MB of a transcript first
const TAIL_MAX = 64 << 20;
const HEAD_BYTES = 4096;

// Tool calls that may stay open for a long time on purpose: a foreground subagent call waits for
// that subagent, whose own transcript is watched on its own.
const LONG_TOOLS = new Set(["Agent", "Task"]);

// A background task id, for example b71gy7uad. It must also exist as a task output file.
const TASK_RE = /\bb[a-z0-9]{8}\b/g;

// Words that say an idle agent is itself waiting. They must be first person or open a sentence:
// final reports often say "this check waits on P-21", which is about a task, not the agent.
const WAIT_RES = [
  /(?:^|[.!?:\n]\s*|\*\*|\b(?:i'?m|i am|we'?re|we are|still|now|and|so|am)\s+)waiting (?:for|on|until)\b/gi,
  /\b(?:i'?ll|i will|we'?ll|we will|i)\s+(?:now\s+|then\s+|just\s+)?wait\b/gi,
  /\b(?:i'?m|i am)\s+standing by\b|(?:^|[.!?\n]\s*)standing by\b/gi,
  /\b(?:i'?ll|i will)\s+(?:report|reply|continue|resume|carry on|pick (?:it|this|that) up|check)\b[^.\n]{0,50}\b(?:when|once|after)\b/gi,
  /\b(?:when|once)\b[^.\n]{0,60}\b(?:ends|finishes|completes|is done|lands|comes back)\b[^.\n]{0,12}\bi'?ll\b/gi,
];
// Words just before a match that turn it around ("nothing is waiting on anyone").
const NEGATION_RE = /(?:\b(?:nothing|nobody|no one|not|no longer|no need to|never|nor|without)\b|n't\b)[^.\n]{0,24}$/i;
// Waiting on the user: no amount of waking helps. A bare "for the user" is not enough, since
// final reports say "a note for the user" all the time.
const USER_RE =
  /\b(?:needs?|waiting (?:on|for)|waits? (?:on|for)|blocked (?:on|by|until)|depends on|requires?|pending|until|ask(?:ing)?)\s+(?:the |a )?(?:user|operator|human)(?:'s)?\b|(?:^|\n|\*\*|status:?\s*)blocked(?=\*\*|:|\s+(?:on|by|until|for|waiting)\b|\s*(?:\n|$))/i;

// Dev servers write logs all day. Their output must not count as the chain moving, or DONE would
// never come. A file counts as a server log when its head looks like one and not like a test run.
const SERVER_RE =
  /"msg":"[^"]*listening[^"]*"|\blistening (?:on|at)\b|\bLocal:\s+https?:\/\/|\bready in \d+(?:\.\d+)?\s?m?s\b|^\$ node --watch|"queues":\[|HTTP\/1\.[01]" \d{3}|\bServing HTTP on\b|\bserver (?:is )?running (?:at|on)\b|\bstarted server on\b|\bwebpack compiled\b/im;
const RUN_RE =
  /Running \d+ tests? using|\bTook the e2e lock\b|\bvitest\b|^\s*RUN\s+v\d|\bplaywright test\b|\b\d+ (?:passed|failed)\b|\bjest\b/im;
const SERVER_NAME_RE = /(?:^|[-_.])(?:dev-?)?server(?:[-_.]|$)/i;

const SKIP_DIRS = new Set(["node_modules", ".git", ".pnpm", ".turbo", ".cache", ".next", "dist"]);

// ---------------------------------------------------------------------------------------------
// small helpers

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
function readdirSafe(p) {
  try {
    return fs.readdirSync(p);
  } catch {
    return [];
  }
}
function mtimeSafe(p) {
  try {
    return p ? fs.statSync(p).mtimeMs : 0;
  } catch {
    return 0;
  }
}
function oneLine(s) {
  return String(s ?? "").replace(/\s+/g, " ").trim();
}
function cut(s, n) {
  const t = oneLine(s);
  return t.length > n ? t.slice(0, n - 3) + "..." : t;
}
function quote(s, n = 200) {
  return '"' + cut(s, n).replace(/"/g, "'") + '"';
}
function hhmm(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "?";
  return new Date(ms).toISOString().slice(11, 16) + "Z";
}
function mins(ms) {
  if (!Number.isFinite(ms)) return "?";
  return String(Math.max(0, Math.round(ms / MIN)));
}
function tsOf(o) {
  const t = Date.parse(o?.timestamp ?? "");
  return Number.isFinite(t) ? t : NaN;
}

function readTail(file, bytes) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const len = size - start;
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) {
      const n = fs.readSync(fd, buf, off, len - off, start + off);
      if (!n) break;
      off += n;
    }
    let text = buf.toString("utf8", 0, off);
    if (start > 0) {
      const nl = text.indexOf("\n");
      text = nl >= 0 ? text.slice(nl + 1) : "";
    }
    return { text, whole: start === 0 };
  } finally {
    fs.closeSync(fd);
  }
}

function readHead(file, bytes = HEAD_BYTES) {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(bytes);
      const n = fs.readSync(fd, buf, 0, bytes, 0);
      return buf.toString("utf8", 0, n);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

// ---------------------------------------------------------------------------------------------
// arguments

const HELP = `agent-stall-watch: watch a session's background agents and print one line when they stall,
finish or reach an impasse.

  node stall-watch.mjs --session <id|latest> [flags]      watch (run it with run_in_background)
  node stall-watch.mjs --session <id> --once [--json]     print a status table and exit
  node stall-watch.mjs --session <id> --stop              stop this session's watcher
  node stall-watch.mjs --hook                             UserPromptSubmit hook (JSON on stdin)

Flags:
  --quiet-minutes N    idle waiter + nothing moving this long = STALL waiting (default 30)
  --open-minutes N     a tool call open this long = STALL open-call (default 15)
  --done-minutes N     nothing moving this long and nobody waiting = DONE (default 15)
  --grace-minutes N    after a restart, how long a woken agent gets before a repeat is an
                       IMPASSE (default 5)
  --wake-minutes N     how long after its task ends an idle waiter has to wake (default 3)
  --window-hours N     agents changed in this many hours are checked (default 6)
  --heavy-k N          an agent whose last call sent more than N thousand tokens of context =
                       COST, reported once per agent (default 450; 0 turns it off)
  --interval-ms N      time between checks (default 60000)
  --ignore a,b         agent ids (or prefixes) to leave out; kept in the state file
  --fresh              forget earlier reports and ignores for this session (new long session)
  --projects-root DIR  default ~/.claude/projects
  --temp-root DIR      default <os temp>/claude
  --max-loops N        test flag: give up after N checks and print TIMEOUT
`;

function parseArgs(argv) {
  const o = {
    session: null,
    once: false,
    json: false,
    stop: false,
    hook: false,
    fresh: false,
    help: false,
    quietMinutes: 30,
    openMinutes: 15,
    doneMinutes: 15,
    graceMinutes: 5,
    wakeMinutes: 3,
    windowHours: 6,
    heavyK: 450,
    intervalMs: 60_000,
    maxLoops: 0,
    ignore: [],
    projectsRoot: path.join(os.homedir(), ".claude", "projects"),
    tempRoot: path.join(os.tmpdir(), "claude"),
  };
  const num = (name, v) => {
    const n = Number(v);
    if (v === undefined || !Number.isFinite(n) || n < 0) throw new Error(`${name} needs a number, got ${v}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf("=");
    const k = a.startsWith("--") && eq > 0 ? a.slice(0, eq) : a;
    const inline = a.startsWith("--") && eq > 0 ? a.slice(eq + 1) : undefined;
    const val = () => (inline !== undefined ? inline : argv[++i]);
    switch (k) {
      case "--session": o.session = val(); break;
      case "--once": o.once = true; break;
      case "--json": o.json = true; break;
      case "--stop": o.stop = true; break;
      case "--hook": o.hook = true; break;
      case "--fresh": o.fresh = true; break;
      case "--help": case "-h": o.help = true; break;
      case "--quiet-minutes": o.quietMinutes = num(k, val()); break;
      case "--open-minutes": o.openMinutes = num(k, val()); break;
      case "--heavy-k": o.heavyK = num(k, val()); break;
      case "--done-minutes": o.doneMinutes = num(k, val()); break;
      case "--grace-minutes": o.graceMinutes = num(k, val()); break;
      case "--wake-minutes": o.wakeMinutes = num(k, val()); break;
      case "--window-hours": o.windowHours = num(k, val()); break;
      case "--interval-ms": o.intervalMs = Math.max(50, num(k, val())); break;
      case "--max-loops": o.maxLoops = Math.floor(num(k, val())); break;
      case "--ignore": o.ignore.push(...String(val() ?? "").split(",").map((s) => s.trim()).filter(Boolean)); break;
      case "--projects-root": o.projectsRoot = path.resolve(String(val())); break;
      case "--temp-root": o.tempRoot = path.resolve(String(val())); break;
      default: throw new Error(`unknown argument ${a} (see --help)`);
    }
  }
  return o;
}

// ---------------------------------------------------------------------------------------------
// where things live

function findTempDir(sid, tempRoot) {
  for (const h of readdirSafe(tempRoot)) {
    const p = path.join(tempRoot, h, sid);
    if (isDir(p)) return p;
  }
  return null;
}

function stateFileFor(sid, tempRoot) {
  const tempDir = findTempDir(sid, tempRoot);
  const scratchpad = tempDir ? path.join(tempDir, "scratchpad") : path.join(tempRoot, "agent-stall-watch", sid);
  return { tempDir, scratchpad, stateFile: path.join(scratchpad, STATE_NAME) };
}

function latestSession(o) {
  const slug = process.cwd().replace(/[^A-Za-z0-9]/g, "-").toLowerCase();
  const dirName = readdirSafe(o.projectsRoot).find((d) => d.toLowerCase() === slug);
  if (!dirName) throw new Error(`no project folder for ${process.cwd()} under ${o.projectsRoot}`);
  const dir = path.join(o.projectsRoot, dirName);
  let best = null;
  for (const f of readdirSafe(dir)) {
    if (!f.endsWith(".jsonl")) continue;
    const m = mtimeSafe(path.join(dir, f));
    if (!best || m > best.m) best = { sid: f.slice(0, -6), m };
  }
  if (!best) throw new Error(`no session transcripts in ${dir}`);
  return best.sid;
}

function resolveSession(o) {
  let sid = o.session;
  if (!sid) throw new Error("--session <id> is required (or --session latest)");
  if (sid === "latest") sid = latestSession(o);
  if (!/^[A-Za-z0-9._-]+$/.test(sid)) throw new Error(`bad session id ${sid}`);
  let projectDir = null;
  for (const d of readdirSafe(o.projectsRoot)) {
    const p = path.join(o.projectsRoot, d);
    if (isFile(path.join(p, sid + ".jsonl")) || isDir(path.join(p, sid))) {
      projectDir = p;
      break;
    }
  }
  const { tempDir, scratchpad, stateFile } = stateFileFor(sid, o.tempRoot);
  if (!projectDir && !tempDir) throw new Error(`session ${sid} not found under ${o.projectsRoot} or ${o.tempRoot}`);
  return {
    sid,
    projectDir,
    subagentsDir: projectDir ? path.join(projectDir, sid, "subagents") : null,
    mainTranscript: projectDir ? path.join(projectDir, sid + ".jsonl") : null,
    tempDir,
    tasksDir: tempDir ? path.join(tempDir, "tasks") : null,
    scratchpad,
    stateFile,
  };
}

// ---------------------------------------------------------------------------------------------
// state file

function readState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, "utf8"));
    return s && typeof s === "object" ? s : {};
  } catch {
    return {};
  }
}

function writeState(file, s) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(s, null, 2) + "\n");
  } catch {
    // A state file we cannot write only costs the ALREADY and IMPASSE checks.
  }
}

// Alive means the pid answers AND the watcher wrote a heartbeat recently, so a reused pid on
// Windows is not taken for a watcher.
function watcherAlive(s, now = Date.now()) {
  if (!s || !s.pid || !pidAlive(s.pid)) return false;
  const limit = Math.max(3 * (Number(s.intervalMs) || 60_000), 0) + 2 * MIN;
  return Number.isFinite(s.heartbeatAt) && now - s.heartbeatAt < limit;
}

// ---------------------------------------------------------------------------------------------
// reading one agent transcript

const transcriptCache = new Map();

// The line Claude Code writes when the user turns down a tool call or presses Esc. The agent then
// stops for good: nothing wakes it, and its meta file is never marked finished.
const INTERRUPT_RE = /^\s*\[Request interrupted by user/;

function userText(o) {
  const c = o.message?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
}

function summarize(conv) {
  const out = { state: "empty", open: [], words: "", lastAssistantTs: NaN, sinceTs: NaN, stop: null, ctx: 0 };
  if (!conv.length) return out;
  const results = new Set();
  let lastA = -1;
  for (let i = 0; i < conv.length; i++) {
    const o = conv[i];
    const c = o.message?.content;
    if (o.type === "user" && Array.isArray(c)) {
      for (const b of c) if (b && b.type === "tool_result" && b.tool_use_id) results.add(b.tool_use_id);
    }
    if (o.type === "assistant") lastA = i;
  }
  const last = conv[conv.length - 1];
  out.sinceTs = tsOf(last);
  out.interrupted = last.type === "user" && INTERRUPT_RE.test(userText(last));
  if (lastA >= 0) {
    const msgId = conv[lastA].message?.id;
    const parts = msgId ? conv.filter((o) => o.type === "assistant" && o.message?.id === msgId) : [conv[lastA]];
    const texts = [];
    const uses = [];
    let tmax = NaN;
    for (const p of parts) {
      const t = tsOf(p);
      if (Number.isFinite(t) && !(t <= tmax)) tmax = t;
      for (const b of p.message?.content || []) {
        if (b && b.type === "text" && b.text) texts.push(b.text);
        if (b && b.type === "tool_use") uses.push({ id: b.id, name: b.name, input: b.input, ts: t });
      }
    }
    out.lastAssistantTs = tmax;
    out.words = texts.join("\n\n");
    // The context the agent's last call sent: every later call re-reads at least this much.
    for (let i = parts.length - 1; i >= 0; i--) {
      const u = parts[i].message?.usage;
      if (u) {
        out.ctx = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        break;
      }
    }
    out.open = uses.filter((u) => !results.has(u.id));
    out.lastUse = uses.length ? uses[uses.length - 1] : null;
    out.stop = parts[parts.length - 1].message?.stop_reason ?? null;
  }
  if (out.interrupted) out.state = "interrupted";
  else if (last.type === "user") out.state = "thinking";
  else if (out.open.some((u) => !LONG_TOOLS.has(u.name))) out.state = "open-call";
  else if (out.open.length) out.state = "subagent";
  else if (out.stop === "tool_use") out.state = "thinking"; // lines of a message still being written
  else out.state = "idle";
  return out;
}

function analyzeTranscript(file, size, mtimeMs) {
  const hit = transcriptCache.get(file);
  if (hit && hit.size === size && hit.mtimeMs === mtimeMs) return hit.summary;
  let bytes = TAIL_START;
  let summary;
  for (;;) {
    const { text, whole } = readTail(file, bytes);
    const conv = [];
    for (const line of text.split("\n")) {
      if (line.charCodeAt(0) !== 123) continue; // "{"
      if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue; // a line still being written
      }
      if (o.type === "assistant" || o.type === "user") conv.push(o);
    }
    if (conv.some((o) => o.type === "assistant") || whole || bytes >= TAIL_MAX) {
      summary = summarize(conv);
      break;
    }
    bytes *= 8;
  }
  transcriptCache.set(file, { size, mtimeMs, summary });
  return summary;
}

function hasWaitingWords(text) {
  let first = -1;
  for (const re of WAIT_RES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      // skip the punctuation the match may start with, so the check below sees the boundary
      let at = m.index;
      while (at < m.index + m[0].length && /[\s.!?:*]/.test(text[at])) at++;
      const before = text.slice(Math.max(0, at - 40), at);
      if (!NEGATION_RE.test(before)) {
        if (first < 0 || at < first) first = at;
        break;
      }
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return first;
}

function sentenceAround(text, idx) {
  if (idx < 0) return text.slice(-200);
  let s = idx;
  while (s > 0 && !/[.!?\n]/.test(text[s - 1])) s--;
  let e = idx;
  while (e < text.length && !/[.!?\n]/.test(text[e])) e++;
  return text.slice(s, Math.min(text.length, e + 1));
}

// ---------------------------------------------------------------------------------------------
// tasks and other activity

function taskEndOf(file) {
  try {
    const { text } = readTail(file, 400);
    const m = text.match(/\[(exited with code (-?\d+)|killed|stopped|cancelled|canceled|failed[^\]]*)\]\s*$/);
    if (!m) return null;
    return m[2] !== undefined ? `exit ${m[2]}` : m[1];
  } catch {
    return null;
  }
}

const headCache = new Map();
function looksLikeServer(file, size) {
  let c = headCache.get(file);
  if (!c || size < c.size) {
    const head = readHead(file);
    const run = RUN_RE.test(head);
    c = { size, server: !run && (SERVER_RE.test(head) || SERVER_NAME_RE.test(path.basename(file))) };
    headCache.set(file, c);
  } else {
    c.size = size;
  }
  return c.server;
}

function statFiles(dir, depth, out, skip) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 1 && !SKIP_DIRS.has(e.name)) statFiles(p, depth - 1, out, skip);
    } else if (e.isFile()) {
      if (skip && skip(e.name, p)) continue;
      try {
        const st = fs.statSync(p);
        out.push({ path: p, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // gone between readdir and stat
      }
    }
  }
}

function taskState(ctx, id, now) {
  const file = ctx.tasksDir ? path.join(ctx.tasksDir, id + ".output") : null;
  if (!file || !isFile(file)) return { id, exists: false, file, text: "not found in the tasks folder" };
  const m = mtimeSafe(file);
  const end = taskEndOf(file);
  if (end) return { id, exists: true, file, ended: true, end, endMs: m, text: `ended (${end}) at ${hhmm(m)}, ${mins(now - m)} min ago` };
  return { id, exists: true, file, ended: false, lastMs: m, text: `running, last output ${mins(now - m)} min ago` };
}

// ---------------------------------------------------------------------------------------------
// one check

function listAgents(ctx, cutoff, ignore) {
  const agents = [];
  if (!ctx.subagentsDir) return agents;
  for (const f of readdirSafe(ctx.subagentsDir)) {
    if (!f.startsWith("agent-") || !f.endsWith(".jsonl")) continue;
    const id = f.slice(6, -6);
    if ([...ignore].some((p) => id.startsWith(p))) continue;
    const file = path.join(ctx.subagentsDir, f);
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    let meta = {};
    try {
      meta = JSON.parse(fs.readFileSync(path.join(ctx.subagentsDir, `agent-${id}.meta.json`), "utf8"));
    } catch {
      // no meta file
    }
    // An agent quiet since before the window is skipped only when Claude Code marked it finished.
    // One left unfinished (interrupted at a prompt, or dropped) shows as running however old it is,
    // so it is checked too. Measured 2026-11-26: f3's fix agent R, interrupted on Nov 16, showed as
    // running for 10 days while the 6-hour window hid it.
    const stale = st.mtimeMs < cutoff;
    if (stale && (meta.finished === true || !meta.description)) continue;
    let s;
    try {
      s = analyzeTranscript(file, st.size, st.mtimeMs);
    } catch {
      continue;
    }
    agents.push({
      id,
      file,
      mtimeMs: st.mtimeMs,
      desc: oneLine(meta.description || "(no description)"),
      depth: Number(meta.spawnDepth) || 0,
      stale,
      ...s,
    });
  }
  return agents;
}

// ---------------------------------------------------------------------------------------------
// keep-alive loops
//
// Measured 2026-11-27: a lead started `until [ -f flag ] || [ $SECONDS -ge $end ]; do sleep 60;
// done` "while phase 7 agents run". Nothing ever wrote the flag, so the loop kept the lead listed as
// running in the user's terminal for hours (read as a stalled agent), and its end would only have
// woken the lead to re-read its whole context. A loop that waits on a real run's log (grep, tail) is
// a real wait and is left alone; one that tests only a flag file, a timer or nothing is a keep-alive.

const KEEPALIVE_WORDS = /keep-?alive|stay alive|keep (me|myself|the lead) (alive|running)/i;
const LOOP_RE = /\b(until|while)\b([\s\S]*?);\s*do\b([\s\S]*?)\bdone\b/;
const REAL_WAIT_RE = /\b(grep|tail|cat|curl|wc|pnpm|npm|npx|node|vitest|playwright)\b|\btest -s\b|\[\s*-s\b/;

function isKeepAlive(cmd, desc) {
  const c = String(cmd || "");
  if (KEEPALIVE_WORDS.test(String(desc || "")) || KEEPALIVE_WORDS.test(c)) return true;
  const m = c.match(LOOP_RE);
  if (!m) return /^\s*sleep\s+\d{3,}\s*$/.test(c); // a bare long sleep
  const [, , cond, body] = m;
  if (!/\bsleep\b/.test(body)) return false;
  if (REAL_WAIT_RE.test(cond)) return false;
  return true; // the loop only tests flag files, a timer, or nothing at all
}

// Background runs each agent started, from its whole transcript. A keep-alive started hours ago is
// far behind the 1 MB tail the other checks read, so this scan reads every line once and then only
// what was added since (kept per file while the watcher runs).
const bgIndex = new Map();
function backgroundRuns(file, size) {
  let ix = bgIndex.get(file);
  if (!ix || size < ix.offset) {
    ix = { offset: 0, carry: "", uses: new Map(), runs: new Map() };
    bgIndex.set(file, ix);
  }
  if (size > ix.offset) {
    let text = "";
    let fd;
    try {
      fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(size - ix.offset);
      fs.readSync(fd, buf, 0, buf.length, ix.offset);
      text = buf.toString("utf8");
    } catch {
      return ix.runs;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    ix.offset = size;
    const lines = (ix.carry + text).split("\n");
    ix.carry = lines.pop() || "";
    for (const line of lines) {
      const isUse = line.includes('"run_in_background":true');
      const isResult = line.includes(BG_ID_TEXT);
      if (!isUse && !isResult) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      for (const b of o.message?.content || []) {
        if (b && b.type === "tool_use" && b.input && b.input.run_in_background) {
          ix.uses.set(b.id, { cmd: String(b.input.command || ""), desc: String(b.input.description || ""), ts: tsOf(o) });
        }
        if (b && b.type === "tool_result" && ix.uses.has(b.tool_use_id)) {
          const m = JSON.stringify(b.content || "").match(/Command running in background with ID: (b[0-9a-z]{8})/);
          if (m) ix.runs.set(m[1], ix.uses.get(b.tool_use_id));
        }
      }
    }
  }
  return ix.runs;
}

function newestActivity(ctx, agents) {
  const sources = [];
  for (const a of agents) sources.push({ path: a.file, mtimeMs: a.mtimeMs, kind: "transcript" });
  const servers = [];
  const cands = [];
  if (ctx.tasksDir) {
    // a<16 hex>.output files are hard links to agent transcripts, already counted above
    statFiles(ctx.tasksDir, 1, cands, (name) => /^a[0-9a-f]{16}\.output$/.test(name));
    for (const c of cands) c.kind = "task";
  }
  const pad = [];
  statFiles(ctx.scratchpad, 2, pad, (name) => name === STATE_NAME);
  for (const c of pad) c.kind = "scratchpad";
  cands.push(...pad);
  cands.sort((a, b) => b.mtimeMs - a.mtimeMs);
  // Walk newest first and stop at the first file that is not a dev-server log.
  for (const c of cands) {
    if (looksLikeServer(c.path, c.size)) {
      servers.push(c);
      continue;
    }
    sources.push(c);
    break;
  }
  let best = { path: null, mtimeMs: 0, kind: "none" };
  for (const s of sources) if (s.mtimeMs > best.mtimeMs) best = s;
  return { ms: best.mtimeMs, source: best, servers };
}

// A lead often names a subagent's run in its own last words ("P7E3 is waiting on task b..."). The
// run then ends and the subagent, not the lead, picks up the result. So a run started by another
// agent that is working again, or that wrote after the run ended, is that agent's to handle, and
// the agent that only named it is not stalled on it. Measured 2026-11-27 (a false STALL waiting).
const BG_ID_TEXT = "Command running in background with ID: ";
function ownerMovedOn(agents, a, task) {
  for (const b of agents) {
    if (b === a) continue;
    let text = "";
    try {
      text = readTail(b.file, TAIL_START).text;
    } catch {
      continue;
    }
    if (!text.includes(BG_ID_TEXT + task.id)) continue;
    if (b.state !== "idle" || (Number.isFinite(b.lastAssistantTs) && b.lastAssistantTs > task.endMs)) return true;
  }
  return false;
}

// The agents an agent's last words name, matched on the first word of their descriptions (leads
// call their agents "FX8C2", "P7B3", "MG5" and so on). Words like "W5" that start no description
// match nothing.
const AGENT_NAME_RE = /\b([A-Z]{1,5}\d[A-Z0-9]*)\b/g;
function namedAgents(agents, a, words) {
  const names = new Set();
  for (const m of String(words || "").matchAll(AGENT_NAME_RE)) names.add(m[1]);
  if (!names.size) return [];
  const out = [];
  for (const b of agents) {
    if (b === a) continue;
    const first = String(b.desc || "").split(/\s+/)[0];
    if (names.has(first)) out.push(b);
  }
  return out;
}

function evaluate(ctx, o, now, watchStart, state) {
  const cutoff = Math.min(watchStart, now - o.windowHours * HOUR);
  const ignore = new Set([...(Array.isArray(state.ignore) ? state.ignore : []), ...o.ignore]);
  const agents = listAgents(ctx, cutoff, ignore);
  const activity = newestActivity(ctx, agents);
  const mainMs = mtimeSafe(ctx.mainTranscript);
  const quietMs = now - activity.ms;
  const doneQuietMs = now - Math.max(activity.ms, mainMs);

  const stalls = [];
  const busy = [];
  const waiters = [];
  for (const a of agents) {
    a.tasks = [];
    if (a.state === "interrupted") {
      // Stopped for good at a turned-down prompt or an Esc. Report it at once: no wait helps.
      a.forMs = now - (Number.isFinite(a.sinceTs) ? a.sinceTs : a.mtimeMs);
      a.call = a.lastUse || null;
      stalls.push({ kind: "interrupted", sub: "interrupted", agent: a, key: `interrupted:${a.id}`, rank: 0 });
      continue;
    }
    if (a.state === "subagent" && a.stale) {
      // An Agent call open since before the window: nothing it waits on is still moving.
      a.forMs = now - a.mtimeMs;
      stalls.push({ kind: "open-call", sub: "silent", agent: a, key: `silent:${a.id}:${a.mtimeMs}`, rank: 2 });
      continue;
    }
    if (a.state === "open-call") {
      const call = a.open.find((u) => !LONG_TOOLS.has(u.name));
      const since = Number.isFinite(call.ts) ? call.ts : a.mtimeMs;
      a.forMs = now - since;
      a.call = call;
      if (a.forMs >= o.openMinutes * MIN) stalls.push({ kind: "open-call", sub: "call", agent: a, key: `open:${a.id}:${call.id}`, rank: 0 });
      else busy.push(a);
      continue;
    }
    if (a.state === "thinking") {
      const since = Math.max(Number.isFinite(a.sinceTs) ? a.sinceTs : 0, 0) || a.mtimeMs;
      a.forMs = now - Math.max(since, a.mtimeMs);
      if (a.forMs >= o.openMinutes * MIN) stalls.push({ kind: "open-call", sub: "silent", agent: a, key: `silent:${a.id}:${since}`, rank: 2 });
      else busy.push(a);
      continue;
    }
    if (a.state === "subagent" || a.state === "empty") {
      a.forMs = now - a.mtimeMs;
      if (a.state === "subagent") busy.push(a);
      continue;
    }
    // idle
    a.forMs = now - (Number.isFinite(a.lastAssistantTs) ? a.lastAssistantTs : a.mtimeMs);
    const w = a.words || "";
    const t = w.length <= 700 ? w : w.slice(0, 400) + "\n" + w.slice(-700);
    const idx = hasWaitingWords(t);
    const user = USER_RE.test(t);
    const ids = [...new Set(w.match(TASK_RE) || [])];
    for (const id of ids) {
      const ts = taskState(ctx, id, now);
      if (ts.exists || /\d/.test(id)) a.tasks.push(ts);
    }
    const namesRunningTask = a.tasks.some((x) => x.exists && !x.ended);
    a.waiting = idx >= 0 || user || namesRunningTask;
    a.waitsOnUser = user && !a.tasks.some((x) => x.exists);
    const userIdx = user ? t.search(USER_RE) : -1;
    a.quote = sentenceAround(t, idx >= 0 ? idx : userIdx);
    if (!a.waiting) continue;
    waiters.push(a);
    if (a.waitsOnUser) continue;
    // A lead waiting on agents it names ("I'm waiting on FX8C2, FX8A2 and P8V4"): when every one of
    // them has finished, it is stuck. Measured 2026-11-27: with nothing of its own running, a lead's
    // agents send their results to the main session, so the lead never woke, 74 min in the worst case.
    const named = namedAgents(agents, a, w);
    if (named.length && !namesRunningTask && named.every((b) => b.state === "idle" && !b.waiting)) {
      const lastDone = Math.max(...named.map((b) => (Number.isFinite(b.lastAssistantTs) ? b.lastAssistantTs : b.mtimeMs)));
      if (now - Math.max(lastDone, a.lastAssistantTs || 0) >= o.wakeMinutes * MIN) {
        a.doneAgents = named;
        stalls.push({ kind: "waiting", sub: "agents-done", agent: a, key: `wait:${a.id}:${a.lastAssistantTs}`, rank: 1 });
        continue;
      }
    }
    // An agent that names a run still going is waiting on that run, even if it also names one that
    // ended (2026-11-27: "I've stopped keep-alive task X. ... waiting on Y" with Y still running).
    const ended = namesRunningTask
      ? null
      : a.tasks.find((x) => x.ended && now - Math.max(x.endMs, a.lastAssistantTs || 0) >= o.wakeMinutes * MIN && !ownerMovedOn(agents, a, x));
    if (ended) {
      stalls.push({ kind: "waiting", sub: "task-ended", agent: a, task: ended, key: `wait:${a.id}:${a.lastAssistantTs}`, rank: 1 });
    } else if (quietMs >= o.quietMinutes * MIN) {
      stalls.push({ kind: "waiting", sub: "quiet", agent: a, key: `wait:${a.id}:${a.lastAssistantTs}`, rank: 3 });
    }
  }
  stalls.sort((x, y) => x.rank - y.rank || y.agent.depth - x.agent.depth || y.agent.forMs - x.agent.forMs);
  // Agents that will make more calls (working, or idle and waiting) with a context over the limit.
  // An idle agent that is done costs nothing until something wakes it, so it is left out.
  const heavies =
    o.heavyK > 0
      ? agents
          .filter((a) => a.ctx >= o.heavyK * 1000 && a.state !== "interrupted" && (a.state !== "idle" || a.waiting))
          .sort((x, y) => y.ctx - x.ctx)
      : [];
  // Keep-alive loops still running, in any agent that is not stopped for good.
  const keepalives = [];
  for (const a of agents) {
    if (a.state === "interrupted") continue;
    let size = 0;
    try {
      size = fs.statSync(a.file).size;
    } catch {
      continue;
    }
    for (const [taskId, run] of backgroundRuns(a.file, size)) {
      if (!isKeepAlive(run.cmd, run.desc)) continue;
      const ts = taskState(ctx, taskId, now);
      if (!ts.exists || ts.ended) continue;
      keepalives.push({ agent: a, taskId, run });
    }
  }
  return { now, cutoff, agents, activity, mainMs, quietMs, doneQuietMs, stalls, busy, waiters, heavies, keepalives };
}

// ---------------------------------------------------------------------------------------------
// the one line

function callText(call) {
  const inp = call.input || {};
  if (typeof inp.command === "string") return inp.command;
  return JSON.stringify(inp);
}

function othersWaiting(ev, except) {
  const rest = ev.waiters.filter((a) => a !== except).slice(0, 3);
  if (!rest.length) return "";
  return "; also waiting: " + rest.map((a) => `${a.id} ${quote(a.desc, 40)}`).join(", ");
}

function stallLine(s, ev, o) {
  const a = s.agent;
  const who = `agent=${a.id} ${quote(a.desc, 80)}`;
  if (s.sub === "interrupted") {
    const last = a.call ? `; its last call: ${a.call.name} ${quote(callText(a.call), 160)}` : "";
    const at = ev.now - a.forMs;
    const long = a.forMs >= 20 * HOUR;
    const howLong = a.forMs >= 48 * HOUR ? `${Math.floor(a.forMs / (24 * HOUR))} days` : `${mins(a.forMs)} min`;
    const when = long ? new Date(at).toISOString().slice(0, 16).replace("T", " ") + "Z" : hhmm(at);
    return `STALL interrupted ${who}: stopped ${howLong} ago at ${when} when a tool call was turned down or Esc was pressed, and it never resumed. It is not marked finished, so it still shows as running${last}. Check whether another agent finished its work; resume it with SendMessage if not, then leave it out with --ignore ${a.id}`;
  }
  if (s.sub === "call") {
    return `STALL open-call ${who}: ${a.call.name} call open ${mins(a.forMs)} min since ${hhmm(ev.now - a.forMs)}, over the ${o.openMinutes} min limit (a held permission prompt or a hang): ${quote(callText(a.call), 200)}`;
  }
  if (s.sub === "silent") {
    return `STALL open-call ${who}: no reply for ${mins(a.forMs)} min after its last tool result or message (the model call may be hung, or the agent was stopped)`;
  }
  const taskBits = a.tasks.length ? "; " + a.tasks.map((x) => `task ${x.id} ${x.text}${x.file && x.exists ? `, output ${x.file}` : ""}`).join("; ") : "; it names no task id";
  if (s.sub === "agents-done") {
    const done = (a.doneAgents || []).map((b) => `${String(b.desc).split(/\s+/)[0]} (${b.id}) at ${hhmm(Number.isFinite(b.lastAssistantTs) ? b.lastAssistantTs : b.mtimeMs)}`).join(", ");
    return `STALL waiting ${who}: idle ${mins(a.forMs)} min, says ${quote(a.quote, 200)}; every agent it names has finished (${done}) and it has not woken. With nothing of its own running, a lead's agents report to the main session instead: wake it with SendMessage and their results${othersWaiting(ev, a)}`;
  }
  const why =
    s.sub === "task-ended"
      ? `the task it waits on ended and it has not woken`
      : `nothing active for ${mins(ev.quietMs)} min (newest: ${ev.activity.source.path ? path.basename(ev.activity.source.path) : "none"} at ${hhmm(ev.activity.ms)})`;
  return `STALL waiting ${who}: idle ${mins(a.forMs)} min, says ${quote(a.quote, 200)}; ${why}${taskBits}${othersWaiting(ev, a)}`;
}

function shortKind(s) {
  if (s.sub === "interrupted") return `still stopped after the interruption (${mins(s.agent.forMs)} min)`;
  if (s.sub === "call") return `${s.agent.call.name} call still open (${mins(s.agent.forMs)} min)`;
  if (s.sub === "silent") return `still no reply (${mins(s.agent.forMs)} min)`;
  return `still idle and waiting (${mins(s.agent.forMs)} min), says ${quote(s.agent.quote, 160)}`;
}

function decide(ev, o, run) {
  const reported = run.reported || {};
  const fresh = ev.stalls.filter((s) => !reported[s.key]);
  const seen = ev.stalls.filter((s) => reported[s.key]);
  if (fresh.length) {
    const s = fresh[0];
    return { word: "STALL", key: s.key, line: stallLine(s, ev, o) };
  }
  // A heavy context is reported once per agent and never becomes an IMPASSE: the fix (a handoff
  // at the agent's next commit) can take an hour, and nothing is stuck meanwhile.
  // A keep-alive loop: reported once per task, like COST heavy, since nothing is stuck.
  const ka = (ev.keepalives || []).find((k) => !reported[`keepalive:${k.taskId}`]);
  if (ka) {
    const since = Number.isFinite(ka.run.ts) ? ` since ${hhmm(ka.run.ts)}` : "";
    return {
      word: "COST",
      key: `keepalive:${ka.taskId}`,
      line: `COST keepalive agent=${ka.agent.id} ${quote(ka.agent.desc, 80)}: task ${ka.taskId} has run${since} as a wait loop with no real run behind it (${quote(ka.run.desc || "no description", 60)}): ${quote(ka.run.cmd, 160)}. It keeps the agent listed as running in the terminal, and its end wakes the agent only to re-read its context. Stop it (TaskStop ${ka.taskId}) and tell the agent never to start keep-alive loops. Reported once for this task.`,
    };
  }
  const heavy = (ev.heavies || []).find((a) => !reported[`heavy:${a.id}`]);
  if (heavy) {
    const k = Math.round(heavy.ctx / 1000);
    const waits = heavy.waiting ? " It is waiting, so its next wake pays this again." : "";
    return {
      word: "COST",
      key: `heavy:${heavy.id}`,
      line: `COST heavy agent=${heavy.id} ${quote(heavy.desc, 80)}: its last call sent ${k}k tokens of context, over the ${o.heavyK}k limit, and every later call re-reads all of it.${waits} Hand it off to a fresh agent at its next commit or phase end: it writes a handoff file, stops everything it started, and ends. Reported once for this agent.`,
    };
  }
  if (seen.length) {
    if (run.uptimeMs < o.graceMinutes * MIN) return { word: null, why: `a stall reported before is still there; giving the woken agent ${o.graceMinutes} min` };
    const s = seen[0];
    const r = reported[s.key];
    return {
      word: "IMPASSE",
      key: s.key,
      line: `IMPASSE repeat agent=${s.agent.id} ${quote(s.agent.desc, 80)}: the same ${s.kind} stall was reported at ${hhmm(r.lastAt)} and nothing changed: ${shortKind(s)}. Waking it did not help.`,
    };
  }
  if (ev.busy.length) return { word: null, why: `${ev.busy.length} agent(s) working` };
  const need = o.doneMinutes * MIN;
  if (ev.doneQuietMs < need) return { word: null, why: `last activity ${mins(ev.doneQuietMs)} min ago (DONE needs ${o.doneMinutes})` };
  if (run.uptimeMs < need) return { word: null, why: `watch running ${mins(run.uptimeMs)} min (DONE needs ${o.doneMinutes})` };
  if (ev.waiters.length && ev.waiters.every((a) => a.waitsOnUser)) {
    const list = ev.waiters.slice(0, 3).map((a) => `agent=${a.id} ${quote(a.desc, 60)} says ${quote(a.quote, 160)}`).join("; ");
    return { word: "IMPASSE", line: `IMPASSE user: ${ev.waiters.length} agent(s) wait on the user and nothing else is running: ${list}` };
  }
  if (ev.waiters.length) return { word: null, why: `${ev.waiters.length} agent(s) waiting, quiet ${mins(ev.quietMs)} of ${o.quietMinutes} min` };
  return {
    word: "DONE",
    line: `DONE no open calls, nothing active for ${mins(ev.doneQuietMs)} min, no agent waiting (${ev.agents.length} agent(s) checked, changed since ${hhmm(ev.cutoff)})`,
  };
}

// ---------------------------------------------------------------------------------------------
// --once table

function stateLabel(a) {
  if (a.state === "interrupted") return "interrupted";
  if (a.state === "open-call") return `open call ${a.call ? a.call.name : ""}`.trim();
  if (a.state === "thinking") return "working";
  if (a.state === "subagent") return "waiting on subagent";
  if (a.state === "empty") return "no messages";
  if (a.waitsOnUser) return "idle, waits on user";
  if (a.waiting) return "idle, waiting";
  return "idle";
}

function printOnce(ctx, o, ev, verdict, state) {
  if (o.json) {
    const out = {
      session: ctx.sid,
      verdict: verdict.word ? { word: verdict.word, line: verdict.line } : { word: null, why: verdict.why },
      quietMin: ev.quietMs / MIN,
      doneQuietMin: ev.doneQuietMs / MIN,
      activity: ev.activity.source.path,
      servers: ev.activity.servers.map((s) => s.path),
      agents: ev.agents.map((a) => ({ id: a.id, desc: a.desc, state: a.state, waiting: !!a.waiting, waitsOnUser: !!a.waitsOnUser, ctx: a.ctx || 0, heavy: (ev.heavies || []).includes(a), tasks: (a.tasks || []).map((t) => t.id) })),
      watcher: watcherAlive(state) ? state.pid : null,
    };
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  const lines = [];
  lines.push(`agent-stall-watch status for session ${ctx.sid}`);
  lines.push(`now ${hhmm(ev.now)} | agents changed since ${hhmm(ev.cutoff)} | limits: open call ${o.openMinutes} min, quiet ${o.quietMinutes} min, done ${o.doneMinutes} min`);
  lines.push(`transcripts: ${ctx.subagentsDir || "(none)"}`);
  lines.push(`tasks:       ${ctx.tasksDir || "(none)"}`);
  const alive = watcherAlive(state);
  lines.push(`state:       ${ctx.stateFile} (watcher ${alive ? `running, pid ${state.pid}, since ${hhmm(state.startedAt)}, last check ${hhmm(state.heartbeatAt)}` : "not running"})`);
  lines.push("");
  const rows = [["AGENT", "DEPTH", "STATE", "FOR", "CONTEXT", "DESCRIPTION"]];
  const notes = new Map();
  const sorted = [...ev.agents].sort((x, y) => y.mtimeMs - x.mtimeMs);
  const heavy = new Set((ev.heavies || []).map((a) => a.id));
  for (const a of sorted) {
    const ctxText = a.ctx ? `${Math.round(a.ctx / 1000)}k${heavy.has(a.id) ? " !" : ""}` : "-";
    rows.push([a.id, String(a.depth), stateLabel(a), `${mins(a.forMs)} min`, ctxText, cut(a.desc, 60)]);
    const n = [];
    if (a.state === "open-call" && a.call) n.push(`call: ${quote(callText(a.call), 120)}`);
    if (a.waiting) n.push(`says: ${quote(a.quote, 140)}`);
    for (const t of a.tasks || []) if (a.waiting) n.push(`task ${t.id}: ${t.text}`);
    for (const k of ev.keepalives || []) if (k.agent === a) n.push(`keep-alive loop still running: task ${k.taskId}: ${quote(k.run.cmd, 110)}`);
    if (n.length) notes.set(a.id, n);
  }
  if (rows.length === 1) lines.push("(no agents changed in the window)");
  else {
    const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
    rows.forEach((r) => {
      lines.push(r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i]))).join("  "));
      for (const n of notes.get(r[0]) || []) lines.push(" ".repeat(w[0] + 2) + n);
    });
  }
  lines.push("");
  const src = ev.activity.source;
  lines.push(`activity: newest ${src.path ? `${mins(ev.quietMs)} min ago, ${src.kind} ${src.path}` : "none found"}`);
  lines.push(`main session transcript: ${ev.mainMs ? `changed ${mins(ev.now - ev.mainMs)} min ago` : "not found"}`);
  const recentServers = ev.activity.servers.filter((s) => ev.now - s.mtimeMs < HOUR);
  if (recentServers.length) lines.push(`not counted (dev-server logs): ${recentServers.slice(0, 6).map((s) => path.basename(s.path)).join(", ")}${recentServers.length > 6 ? ", ..." : ""}`);
  const nReported = Object.keys(state.reported || {}).length;
  lines.push(`earlier reports kept for this session: ${nReported}${(state.ignore || []).length ? `; ignored agents: ${state.ignore.join(", ")}` : ""}`);
  lines.push(`verdict now: ${verdict.word ? verdict.line : `none (${verdict.why})`}`);
  console.log(lines.join("\n"));
}

// ---------------------------------------------------------------------------------------------
// hook mode (UserPromptSubmit)

function osa(a, b) {
  // optimal string alignment distance (edits plus swapped neighbours)
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const NOT_AUTONOMOUS = new Set(["anonymous", "anonymously", "autonomy", "autonomic", "autonomies", "autonomist", "astronomy", "astronomers"]);
function autonomousLike(w) {
  if (w.length < 8 || w.length > 14 || w[0] !== "a" || NOT_AUTONOMOUS.has(w)) return false;
  return osa(w, "autonomous") <= 2 || osa(w, "autonomously") <= 2;
}
const near = (w, target, n = 1) => w === target || (Math.abs(w.length - target.length) <= n && osa(w, target) <= n);
const sessionLike = (w) => near(w, "session") || near(w, "sessions") || w === "run" || w === "runs" || w === "mode";

export function matchesLongAutonomous(prompt) {
  const t = String(prompt || "").toLowerCase().match(/[a-z]+/g) || [];
  for (let i = 0; i < t.length; i++) {
    const w = t[i];
    const ahead = (k) => t.slice(i + 1, i + 1 + k);
    if (w === "long") {
      if (ahead(3).some(autonomousLike)) return true; // long autonomous, long fully autonomous
      if (ahead(2).includes("agentic")) return true; // long agentic
      const nx = ahead(3);
      const r = nx.findIndex((x) => near(x, "running"));
      if (r >= 0 && nx.slice(r + 1).some((x) => near(x, "session") || near(x, "sessions"))) return true; // long running session
    }
    if (w === "longrunning" && ahead(2).some((x) => near(x, "session") || near(x, "sessions"))) return true;
    if (autonomousLike(w)) {
      if (ahead(3).some(sessionLike)) return true; // autonomous session
      if (t.slice(Math.max(0, i - 2), i).includes("agentic") || ahead(2).includes("agentic")) return true; // agentic autonomous
    }
  }
  return false;
}

function looksLikeNotification(prompt) {
  const p = String(prompt || "").trimStart();
  return p.startsWith("<task-notification") || p.startsWith("[SYSTEM NOTIFICATION") || p.startsWith("<agent-message");
}

function readStdin(ms) {
  return new Promise((resolve) => {
    let data = "";
    const done = () => resolve(data);
    const timer = setTimeout(done, ms);
    timer.unref();
    try {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => (data += c));
      process.stdin.on("end", () => {
        clearTimeout(timer);
        done();
      });
      process.stdin.on("error", () => {
        clearTimeout(timer);
        done();
      });
    } catch {
      clearTimeout(timer);
      done();
    }
  });
}

async function runHook(o) {
  // Never block a prompt: give up quietly well under a second.
  setTimeout(() => process.exit(0), 900).unref();
  const raw = await readStdin(600);
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return;
  }
  const prompt = input?.prompt;
  const sid = input?.session_id;
  if (typeof prompt !== "string" || typeof sid !== "string" || !/^[A-Za-z0-9._-]+$/.test(sid)) return;
  if (looksLikeNotification(prompt) || !matchesLongAutonomous(prompt)) return;
  let { tempDir, stateFile } = stateFileFor(sid, o.tempRoot);
  if (!tempDir && typeof input.scratchpad_dir === "string" && input.scratchpad_dir) stateFile = path.join(input.scratchpad_dir, STATE_NAME);
  if (watcherAlive(readState(stateFile))) return;
  const script = SCRIPT_PATH.replace(/\\/g, "/");
  const extra = o.projectsRoot !== path.join(os.homedir(), ".claude", "projects") || o.tempRoot !== path.join(os.tmpdir(), "claude")
    ? ` --projects-root "${o.projectsRoot.replace(/\\/g, "/")}" --temp-root "${o.tempRoot.replace(/\\/g, "/")}"`
    : "";
  const cmd = `node "${script}" --session ${sid} --fresh${extra}`;
  const text = [
      "agent-stall-watch: this prompt asks for a long autonomous session. Start the stall watch now, before you launch agents, with the Bash tool and run_in_background set to true:",
      cmd,
      "It prints one line when it ends. STALL: find the agent it names, read the log of the run it waits on, wake it with SendMessage giving the result, then start the watch again without --fresh. DONE or IMPASSE: do not start it again; on IMPASSE tell the user in plain words what is stuck and on whom. Status: the same command with --once. Stop: the same command with --stop. Skill: agent-stall-watch.",
      "",
    ].join("\n");
  await new Promise((resolve) => process.stdout.write(text, resolve));
}

// ---------------------------------------------------------------------------------------------
// stop

function runStop(ctx) {
  const s = readState(ctx.stateFile);
  if (!watcherAlive(s)) {
    console.log(`NOT-RUNNING no stall watcher is running for session ${ctx.sid}`);
    return;
  }
  const pid = s.pid;
  try {
    process.kill(pid);
  } catch (e) {
    console.log(`ERROR could not stop watcher pid ${pid}: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  s.pid = null;
  s.last = { word: "STOPPED", line: `stopped by --stop`, at: Date.now() };
  writeState(ctx.stateFile, s);
  console.log(`STOPPED stall watcher pid ${pid} for session ${ctx.sid}`);
}

// ---------------------------------------------------------------------------------------------
// watch loop

function runWatch(ctx, o) {
  const state = readState(ctx.stateFile);
  const now0 = Date.now();
  if (watcherAlive(state, now0)) {
    console.log(`ALREADY a stall watcher (pid ${state.pid}) is running for session ${ctx.sid}, started ${hhmm(state.startedAt)}, last check ${hhmm(state.heartbeatAt)}`);
    return;
  }
  if (o.fresh) {
    state.reported = {};
    state.ignore = [];
  }
  state.reported = state.reported && typeof state.reported === "object" ? state.reported : {};
  state.ignore = [...new Set([...(Array.isArray(state.ignore) ? state.ignore : []), ...o.ignore])];
  Object.assign(state, { version: 1, session: ctx.sid, pid: process.pid, startedAt: now0, heartbeatAt: now0, intervalMs: o.intervalMs });
  writeState(ctx.stateFile, state);

  const finish = (word, line, key) => {
    const at = Date.now();
    if (key) {
      const r = state.reported[key] || { count: 0, firstAt: at };
      state.reported[key] = { ...r, count: r.count + 1, lastAt: at, word, line };
    }
    state.pid = null;
    state.last = { word, line, at };
    writeState(ctx.stateFile, state);
    process.stdout.write(line + "\n", () => process.exit(0));
  };
  const quit = () => {
    state.pid = null;
    writeState(ctx.stateFile, state);
    process.exit(0);
  };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);

  let loops = 0;
  let failures = 0;
  const tick = () => {
    const now = Date.now();
    const disk = readState(ctx.stateFile);
    if (disk.pid && disk.pid !== process.pid && pidAlive(disk.pid)) {
      // Another watcher took over (for example after this one was asleep); leave it the state.
      process.stdout.write(`ALREADY another stall watcher (pid ${disk.pid}) took over session ${ctx.sid}; this one stops\n`, () => process.exit(0));
      return;
    }
    try {
      const ev = evaluate(ctx, o, now, now0, state);
      const v = decide(ev, o, { uptimeMs: now - now0, reported: state.reported });
      failures = 0;
      if (v.word) return finish(v.word, v.line, v.key);
      state.heartbeatAt = now;
      state.lastCheck = { at: now, agents: ev.agents.length, busy: ev.busy.length, waiting: ev.waiters.length, why: v.why };
      writeState(ctx.stateFile, state);
    } catch (e) {
      failures++;
      if (failures >= 5) return finish("ERROR", `ERROR the stall watch failed 5 checks in a row: ${cut(e && e.message, 200)}`);
    }
    loops++;
    if (o.maxLoops && loops >= o.maxLoops) return finish("TIMEOUT", `TIMEOUT no report after ${loops} checks (test flag --max-loops)`);
    setTimeout(tick, o.intervalMs);
  };
  tick();
}

// ---------------------------------------------------------------------------------------------

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    if (process.argv.includes("--hook")) return; // a hook never fails loudly
    console.log(`ERROR ${e.message}`);
    process.exitCode = 2;
    return;
  }
  if (o.help) {
    console.log(HELP);
    return;
  }
  if (o.hook) {
    try {
      await runHook(o);
    } catch {
      // never block the prompt
    }
    process.exit(0);
  }
  let ctx;
  try {
    ctx = resolveSession(o);
  } catch (e) {
    console.log(`ERROR ${e.message}`);
    process.exitCode = 2;
    return;
  }
  if (o.stop) return runStop(ctx);
  if (o.once) {
    const state = readState(ctx.stateFile);
    const now = Date.now();
    const ev = evaluate(ctx, o, now, now, state);
    const v = decide(ev, o, { uptimeMs: Infinity, reported: state.reported || {} });
    printOnce(ctx, o, ev, v, state);
    return;
  }
  runWatch(ctx, o);
}

// for the tests
export const internals = { hasWaitingWords, USER_RE, osa, autonomousLike, summarize, looksLikeNotification, isKeepAlive };

const norm = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const isMain = process.argv[1] && norm(path.resolve(process.argv[1])) === norm(SCRIPT_PATH);
if (isMain) main();
