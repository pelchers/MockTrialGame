#!/usr/bin/env node
// Tests for stall-watch.mjs and its UserPromptSubmit hook.
//
//   node stall-watch.test.mjs [--root DIR]
//
// Each run builds fake session folders under DIR/run-<stamp>/ (default: <os temp>/agent-stall-watch-tests)
// with fake transcripts, task output files and scratchpad files, sets their change times with
// fs.utimesSync, and runs the watcher with a short --interval-ms. Nothing is deleted: every run
// gets new folders and leaves them in place.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WATCH = path.join(HERE, "stall-watch.mjs");
const HOOK = path.resolve(HERE, "..", "..", "..", "hooks", "scripts", "agent-stall-watch-detect.sh");
const { internals, matchesLongAutonomous } = await import(pathToFileURL(WATCH).href);

const argRoot = process.argv.indexOf("--root");
const ROOT = argRoot > 0 ? path.resolve(process.argv[argRoot + 1]) : path.join(os.tmpdir(), "agent-stall-watch-tests");
const STAMP = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
const RUN = path.join(ROOT, `run-${STAMP}`);

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `\n     ${detail}` : ""}`);
}

// ---------------------------------------------------------------------------------------------
// fixture builders

const ago = (min) => Date.now() - min * 60_000;
const iso = (min) => new Date(ago(min)).toISOString();
function setAgo(file, min) {
  const t = new Date(ago(min));
  fs.utimesSync(file, t, t);
}
let n = 0;
const hex = () => (++n).toString(16).padStart(4, "0");
const agentId = () => `a${hex()}${"0123456789ab".slice(0, 12)}`;

function userPrompt(min, text) {
  return { type: "user", timestamp: iso(min), message: { role: "user", content: text } };
}
function userResult(min, toolId, text) {
  return { type: "user", timestamp: iso(min), message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: text }] } };
}
function toolUse(min, toolId, name, input) {
  return { type: "assistant", timestamp: iso(min), message: { id: `msg_${toolId}`, role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: toolId, name, input }] } };
}
function said(min, text) {
  return { type: "assistant", timestamp: iso(min), message: { id: `msg_said_${hex()}`, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] } };
}

function saidWithContext(min, text, ctx) {
  const m = said(min, text);
  m.message.usage = { input_tokens: 2, cache_read_input_tokens: ctx - 1002, cache_creation_input_tokens: 1000, output_tokens: 40 };
  return m;
}

function makeCase(name) {
  const base = path.join(RUN, name);
  const sid = `test-${name}-${STAMP}`;
  const projects = path.join(base, "projects");
  const proj = path.join(projects, "C--Fake-Repo");
  const sub = path.join(proj, sid, "subagents");
  const temp = path.join(base, "temp");
  const sess = path.join(temp, "fakehash0000", sid);
  const tasks = path.join(sess, "tasks");
  const pad = path.join(sess, "scratchpad");
  for (const d of [sub, tasks, pad]) fs.mkdirSync(d, { recursive: true });
  const main = path.join(proj, `${sid}.jsonl`);
  fs.writeFileSync(main, JSON.stringify(userPrompt(90, "start the work")) + "\n");
  setAgo(main, 90);
  return { name, sid, projects, temp, sub, tasks, pad, state: path.join(pad, "agent-stall-watch.state.json") };
}

function addAgent(c, desc, lines, minAgo, depth = 1, meta = {}) {
  const id = agentId();
  fs.writeFileSync(path.join(c.sub, `agent-${id}.meta.json`), JSON.stringify({ agentType: "general-purpose", description: desc, spawnDepth: depth, ...meta }));
  const file = path.join(c.sub, `agent-${id}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  setAgo(file, minAgo);
  return id;
}
function addTask(c, id, text, minAgo) {
  const file = path.join(c.tasks, `${id}.output`);
  fs.writeFileSync(file, text);
  setAgo(file, minAgo);
  return file;
}
function addPad(c, name, text, minAgo) {
  const file = path.join(c.pad, name);
  fs.writeFileSync(file, text);
  setAgo(file, minAgo);
  return file;
}

// ---------------------------------------------------------------------------------------------
// running the watcher

function baseArgs(c) {
  return [WATCH, "--session", c.sid, "--projects-root", c.projects, "--temp-root", c.temp, "--interval-ms", "200"];
}
function watchSync(c, extra = [], timeoutMs = 20_000) {
  const r = spawnSync(process.execPath, [...baseArgs(c), "--max-loops", "15", ...extra], { encoding: "utf8", timeout: timeoutMs });
  return { out: (r.stdout || "").trim(), err: (r.stderr || "").trim(), code: r.status };
}
function watchAsync(c, extra = []) {
  const child = spawn(process.execPath, [...baseArgs(c), ...extra], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const done = new Promise((resolve) => child.on("exit", (code) => resolve({ out: out.trim(), code })));
  return { child, done };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(100);
  }
  return false;
}
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}
function oneLine(out) {
  return out.split("\n").filter(Boolean).length === 1;
}

function hook(input) {
  const t0 = Date.now();
  const r = spawnSync("bash", [HOOK], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", timeout: 10_000 });
  return { out: (r.stdout || "").trim(), code: r.status, ms: Date.now() - t0, err: r.error ? String(r.error) : "" };
}

// ---------------------------------------------------------------------------------------------
// word rules

{
  const W = internals.hasWaitingWords;
  const yes = ["Waiting for the toast-affected specs and the timings run.", "Waiting for task bnm5j70bk (the focus test).", "I'm waiting on FA's report.", "I'll wait for the lead's go.", "When the run ends I'll check the counts."];
  const no = ["Done. Nothing is waiting on anyone.", "- **Real-device phone check:** this waits on P-21 and P-83.", "I didn't wait for the run; I read the log.", "FC was waiting on me earlier, so I told FC to go.", "All done. The report is in notes.md."];
  const badYes = yes.filter((s) => W(s) < 0);
  const badNo = no.filter((s) => W(s) >= 0);
  check("words: waiting phrases are read as waiting, reports are not", !badYes.length && !badNo.length, [...badYes, ...badNo].join(" | "));
  const uYes = ["Blocked: this needs the user to pick a price rule.", "This needs the user's decision on Q3.", "**BLOCKED** on the Stripe key."];
  const uNo = ["I left a note for the user.", "The user's decision on Q3 was to keep it.", "Blocked moves stay blocked."];
  const bad = [...uYes.filter((s) => !internals.USER_RE.test(s)), ...uNo.filter((s) => internals.USER_RE.test(s))];
  check("words: waiting on the user is told apart from reports that mention the user", !bad.length, bad.join(" | "));
  const pYes = ["Start a long autonomous session and work through f9", "run a long autonomus sesion overnight", "go agentic autonamous on this", "this is a long agentic job", "kick off a long-running session", "start an atuonomous session please"];
  const pNo = ["fix the board drag bug and run the tests", "the anonymous session cookie is wrong", "autonomous vehicles are cool"];
  const badP = [...pYes.filter((p) => !matchesLongAutonomous(p)), ...pNo.filter((p) => matchesLongAutonomous(p))];
  check("words: long autonomous session prompts match, with typos, and others do not", !badP.length, badP.join(" | "));
}

// ---------------------------------------------------------------------------------------------
// watcher cases

// 1. an open call 20 min old
const cOpen = makeCase("open-call");
const idOpen = addAgent(cOpen, "fix agent FX rules", [userPrompt(25, "fix the rules"), toolUse(20, "toolu_open1", "Bash", { command: "rm -rf C:/App/CDP/apps/staff/dist && pnpm build" })], 20, 2);
{
  const r = watchSync(cOpen);
  check("an open call 20 min old: STALL open-call", r.out.startsWith("STALL open-call") && r.out.includes(idOpen) && r.out.includes("fix agent FX rules") && r.out.includes("rm -rf") && oneLine(r.out), r.out || r.err);
  const s = readJson(cOpen.state);
  check("the state file keeps the report and clears the pid", s.pid === null && Object.values(s.reported || {}).some((x) => x.count === 1), JSON.stringify(s).slice(0, 200));
}

// 6. the same stall twice in a row
{
  const r1 = watchSync(cOpen, ["--max-loops", "4"]);
  check("the same stall inside the grace time: no report yet", r1.out.startsWith("TIMEOUT"), r1.out);
  const r2 = watchSync(cOpen, ["--grace-minutes", "0"]);
  check("the same stall twice in a row: IMPASSE", r2.out.startsWith("IMPASSE repeat") && r2.out.includes(idOpen) && oneLine(r2.out), r2.out);
  const r3 = watchSync(cOpen, ["--fresh"]);
  check("--fresh forgets earlier reports: STALL again", r3.out.startsWith("STALL open-call"), r3.out);
}

// 2. an idle agent naming a task that ended
const cEnded = makeCase("task-ended");
const idEnded = addAgent(cEnded, "tests agent T", [userPrompt(30, "run the suite"), toolUse(12, "toolu_bg1", "Bash", { command: "pnpm e2e", run_in_background: true }), userResult(12, "toolu_bg1", "Command running in background with ID: b1234abcd"), said(10, "Waiting for task b1234abcd (the full Playwright run).")], 10);
addTask(cEnded, "b1234abcd", "Running 5 tests using 1 worker\n  4 passed\n  1 failed\n\n[exited with code 1]\n", 8);
{
  const r = watchSync(cEnded);
  check("an idle agent naming a task that ended: STALL waiting", r.out.startsWith("STALL waiting") && r.out.includes(idEnded) && r.out.includes("b1234abcd") && r.out.includes("ended (exit 1)") && oneLine(r.out), r.out);
}

// 3. a quiet chain past the limit
const cQuiet = makeCase("quiet");
const idQuiet = addAgent(cQuiet, "fix agent FA rules", [userPrompt(50, "go"), said(35, "I'm waiting on the lead's go before I edit board.tsx.")], 35, 2);
const idLead = addAgent(cQuiet, "lead", [userPrompt(60, "lead the work"), said(40, "Waiting for FA's report.")], 40, 1);
{
  const r = watchSync(cQuiet);
  check(
    "a quiet chain past the limit: STALL waiting, naming the deepest agent",
    r.out.startsWith(`STALL waiting agent=${idQuiet}`) && /nothing active for 3\d min/.test(r.out) && r.out.includes(`also waiting: ${idLead}`) && oneLine(r.out),
    r.out,
  );
}

// an agent that never replied after its last tool result
const cSilent = makeCase("silent");
const idSilent = addAgent(cSilent, "review agent R", [userPrompt(30, "review"), toolUse(22, "toolu_s1", "Read", { file_path: "x.ts" }), userResult(21, "toolu_s1", "file text")], 21);
{
  const r = watchSync(cSilent);
  check("no reply 21 min after a tool result: STALL open-call", r.out.startsWith(`STALL open-call agent=${idSilent}`) && r.out.includes("no reply for 21 min"), r.out);
}

// an agent interrupted at a turned-down prompt: reported at once, with its last call
const interruptedLines = (min) => [
  userPrompt(min + 5, "fix the staff table"),
  toolUse(min + 1, "toolu_rm1", "Bash", { command: "rm -f /c/staff-after-*.png; echo done" }),
  userResult(min, "toolu_rm1", "The user doesn't want to proceed with this tool use. The tool use was rejected."),
  { type: "user", timestamp: iso(min), message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } },
];
const cInt = makeCase("interrupted");
const idInt = addAgent(cInt, "fix agent R staff", interruptedLines(3), 3);
{
  const r = watchSync(cInt);
  check(
    "an agent interrupted 3 min ago: STALL interrupted at once, naming its last call",
    r.out.startsWith(`STALL interrupted agent=${idInt}`) && r.out.includes("rm -f /c/staff-after") && r.out.includes(`--ignore ${idInt}`) && oneLine(r.out),
    r.out,
  );
}

// agents quiet for 10 days: one never marked finished is still checked, a finished one is not
const cStale = makeCase("stale");
const idStaleOpen = addAgent(cStale, "fix agent R old", interruptedLines(14_400), 14_400);
const idStaleDone = addAgent(cStale, "fix agent S old", interruptedLines(14_400), 14_400, 1, { finished: true });
{
  const r = watchSync(cStale);
  check("an unfinished agent older than the window: STALL interrupted, with days and a date", r.out.startsWith(`STALL interrupted agent=${idStaleOpen}`) && r.out.includes("stopped 10 days ago at 20") && oneLine(r.out), r.out);
  const t = spawnSync(process.execPath, [...baseArgs(cStale), "--once"], { encoding: "utf8", timeout: 20_000 });
  const table = t.stdout || "";
  check("the table lists the unfinished old agent and leaves out the finished one", table.includes(idStaleOpen) && !table.includes(idStaleDone) && table.includes("interrupted"), table.slice(0, 600));
  const r2 = watchSync(cStale, ["--ignore", idStaleOpen, "--max-loops", "4"]);
  check("--ignore leaves a handled interrupted agent out", !r2.out.startsWith("STALL") && !r2.out.startsWith("IMPASSE"), r2.out);
}

// keep-alive loops: the lead's flag-and-timer loop is reported once; a loop on a real log is not;
// one that ended is not
{
  const W = internals.isKeepAlive;
  const yes = [
    ['S=/x; end=$((SECONDS+30000)); until [ -f "$S/p7-wake.flag" ] || [ $SECONDS -ge $end ]; do sleep 60; done; echo "keep-alive ended"', "Wait while phase 7 agents run"],
    ["while true; do sleep 300; done", ""],
    ["sleep 3600", ""],
    ["until [ -f /tmp/go ]; do sleep 30; done", "Keep-alive wait while agents run"],
  ];
  const no = [
    ["until grep -q 'f6-ns-run3 exit' 'C:/x/run.log'; do sleep 30; done", "Wait for the rerun"],
    ["timeout 9000 bash /c/x/run-c.sh; cat /c/x/summary-c.txt", "Rerun integration and full Playwright"],
    ["until [ -s /c/x/summary.txt ]; do sleep 20; done", "Wait for the summary"],
    ["pnpm --dir /c/App/CDP/apps/api dev", "Start the dev API"],
  ];
  const bad = [...yes.filter(([c, d]) => !W(c, d)).map((x) => "missed: " + x[0]), ...no.filter(([c, d]) => W(c, d)).map((x) => "false: " + x[0])];
  check("keep-alive rule: flag, timer and bare sleep loops match; waits on a real log or run do not", !bad.length, bad.join(" | "));
}
const cKeep = makeCase("keepalive");
const keepLines = (cmd, desc, id) => [
  userPrompt(60, "lead phase 7"),
  toolUse(50, "toolu_ka1", "Bash", { command: cmd, description: desc, run_in_background: true }),
  userResult(50, "toolu_ka1", `Command running in background with ID: ${id}. Output is being written to: x`),
  said(2, "The agents are working. I'll check their reports when they come."),
];
const idKeep = addAgent(cKeep, "lead L7 keep", keepLines("end=$((SECONDS+30000)); until [ -f /x/p7-wake.flag ] || [ $SECONDS -ge $end ]; do sleep 60; done", "Wait while phase 7 agents run", "bkeepa001"), 2, 1);
addAgent(cKeep, "lead L8 log wait", keepLines("until grep -q 'run3 exit' /x/run.log; do sleep 30; done", "Wait for the rerun", "blogwt001"), 2, 1);
addAgent(cKeep, "lead L9 old keep", keepLines("while true; do sleep 300; done", "Keep-alive", "bkeepa002"), 2, 1);
addTask(cKeep, "bkeepa001", "", 0);
addTask(cKeep, "blogwt001", "", 0);
addTask(cKeep, "bkeepa002", "\n[killed]\n", 5);
{
  const r = watchSync(cKeep);
  check(
    "a lead held up by a flag-and-timer loop: COST keepalive naming the task",
    r.out.startsWith(`COST keepalive agent=${idKeep}`) && r.out.includes("task bkeepa001") && r.out.includes("TaskStop bkeepa001") && oneLine(r.out),
    r.out,
  );
  const r2 = watchSync(cKeep, ["--max-loops", "4", "--grace-minutes", "0"]);
  check("after a restart: no second report, the log waiter and the ended loop are not reported", !r2.out.startsWith("COST") && !r2.out.startsWith("STALL") && !r2.out.startsWith("IMPASSE"), r2.out);
  const t = spawnSync(process.execPath, [...baseArgs(cKeep), "--once"], { encoding: "utf8", timeout: 20_000 });
  check("the table notes the keep-alive loop under its agent", (t.stdout || "").includes("keep-alive loop still running: task bkeepa001") && !(t.stdout || "").includes("task blogwt001:") , (t.stdout || "").slice(0, 700));
}

// a lead waits on agents it names; they all finished and it never woke: STALL at once, not after
// 30 quiet minutes. And the same lead with one named agent still working: no STALL.
const leadWaits = (min) => [userPrompt(90, "lead phase 8"), said(min, "I'm waiting on FX8C2, FX8A2, FX8A3 and P8V4.")];
const doneSay = (min, text) => [userPrompt(80, "fix"), said(min, text)];
const cDoneAgents = makeCase("agents-done");
const idLeadDone = addAgent(cDoneAgents, "f10 phase 8 lead", leadWaits(70), 70, 1);
addAgent(cDoneAgents, "FX8C2 server fixes continued", doneSay(60, "I've stopped at a safe point. The report is in phase_8_fix_server.md."), 60, 2);
addAgent(cDoneAgents, "FX8A2 site Lighthouse fixes", doneSay(20, "Every public route is inside the budget. Nothing of mine is still running."), 20, 2);
addAgent(cDoneAgents, "FX8A3 site faults continued", doneSay(40, "I've stopped at the cap. Report: phase_8_fix_site.md."), 40, 2);
addAgent(cDoneAgents, "P8V4 validation walk continued", doneSay(25, "I'm stopping at the call cap. The full report is under P8V4."), 25, 2);
addAgent(cDoneAgents, "Other worker busy", [userPrompt(10, "go"), toolUse(1, "toolu_busy1", "Read", { file_path: "x" }), userResult(1, "toolu_busy1", "text")], 1, 2);
{
  const r = watchSync(cDoneAgents, ["--max-loops", "4"]);
  check(
    "a lead whose named agents all finished: STALL waiting at once, naming them",
    r.out.startsWith(`STALL waiting agent=${idLeadDone}`) && r.out.includes("every agent it names has finished") && r.out.includes("FX8C2") && r.out.includes("P8V4") && oneLine(r.out),
    r.out,
  );
}
const cOneBusy = makeCase("agents-one-busy");
addAgent(cOneBusy, "f10 phase 8 lead", leadWaits(30), 30, 1);
addAgent(cOneBusy, "FX8C2 server fixes continued", doneSay(20, "Done. Report written."), 20, 2);
addAgent(cOneBusy, "P8V4 validation walk continued", [userPrompt(25, "walk"), toolUse(1, "toolu_b2", "Bash", { command: "node walk.mjs | tail -n 40" }), userResult(1, "toolu_b2", "ok")], 1, 2);
{
  const r = watchSync(cOneBusy, ["--max-loops", "4"]);
  check("a lead with one named agent still working: no STALL", !r.out.startsWith("STALL"), r.out);
}

// a lead names a stopped keep-alive and the run it really waits on, still going: no STALL
const cTwo = makeCase("two-tasks");
addAgent(cTwo, "lead L7 two", [userPrompt(40, "lead"), said(6, "I've stopped keep-alive task bstopd001. The commit still needs bstill001 (the rerun), so I'm waiting on it.")], 6, 1);
addTask(cTwo, "bstopd001", "\n[killed]\n", 6);
addTask(cTwo, "bstill001", "", 0);
{
  const r = watchSync(cTwo, ["--max-loops", "4"]);
  check("an agent naming an ended task and a running one it waits on: no STALL", !r.out.startsWith("STALL"), r.out);
}

// a lead names a subagent's run that ended; the subagent is working on the result: no STALL
const cOwner = makeCase("owner");
addAgent(cOwner, "lead L7", [userPrompt(40, "lead"), said(9, "P7E3 is waiting on its e2e run (task bown00001). The others are still running, and keep-alive task bkeep0001 is still waiting.")], 9, 1);
addTask(cOwner, "bkeep0001", "", 0);
addAgent(
  cOwner,
  "worker P7E3",
  [
    userPrompt(30, "fix the car page"),
    toolUse(20, "toolu_own1", "Bash", { command: "pnpm e2e", run_in_background: true }),
    userResult(20, "toolu_own1", "Command running in background with ID: bown00001. Output is being written to: x"),
    said(19, "Waiting for task bown00001."),
    userPrompt(1, "<task-notification><task-id>bown00001</task-id><status>completed</status></task-notification>"),
  ],
  1,
  2,
);
addTask(cOwner, "bown00001", "  3 failed\n\n[exited with code 1]\n", 8);
{
  const r = watchSync(cOwner, ["--max-loops", "4"]);
  check("a lead naming a subagent's ended run while the subagent works on it: no STALL", !r.out.startsWith("STALL"), r.out);
}

// a waiting agent with a 650k context: COST once, then never again and never an IMPASSE
const cHeavy = makeCase("heavy");
const idHeavy = addAgent(cHeavy, "lead L big", [userPrompt(30, "lead"), saidWithContext(2, "Waiting for task bheavy001 (the full e2e run).", 650_000)], 2);
const heavyTask = addTask(cHeavy, "bheavy001", "Running 600 tests using 1 worker\n", 0);
{
  const r = watchSync(cHeavy);
  check(
    "a waiting agent with a 650k context: COST heavy, once",
    r.out.startsWith(`COST heavy agent=${idHeavy}`) && r.out.includes("650k tokens") && r.out.includes("over the 450k limit") && oneLine(r.out),
    r.out,
  );
  fs.appendFileSync(heavyTask, "  ok 1 test\n");
  const r2 = watchSync(cHeavy, ["--max-loops", "4", "--grace-minutes", "0"]);
  check("the same heavy agent after a restart: no second COST and no IMPASSE", r2.out.startsWith("TIMEOUT"), r2.out);
  const t = spawnSync(process.execPath, [...baseArgs(cHeavy), "--once"], { encoding: "utf8", timeout: 20_000 });
  check("the table shows the context, marked heavy", /650k !/.test(t.stdout || ""), (t.stdout || "").slice(0, 500));
  const r3 = watchSync(cHeavy, ["--fresh", "--heavy-k", "0", "--max-loops", "4"]);
  check("--heavy-k 0 turns the check off", r3.out.startsWith("TIMEOUT"), r3.out);
}

// a finished agent with a big context costs nothing more, so DONE still comes
const cDoneHeavy = makeCase("done-heavy");
addAgent(cDoneHeavy, "worker W big", [userPrompt(60, "work"), saidWithContext(20, "All done. The report is in notes.md.", 800_000)], 20);
{
  const r = watchSync(cDoneHeavy, ["--max-loops", "30", "--done-minutes", "0.02"]);
  check("a finished agent with an 800k context: DONE, no COST", r.out.startsWith("DONE"), r.out);
}

// 4. a long run whose log keeps changing
const cLong = makeCase("long-run");
addAgent(cLong, "fix agent FB", [userPrompt(60, "go"), said(40, "Waiting for task b9run0001 (the e2e suite, about an hour).")], 40);
const longTask = addTask(cLong, "b9run0001", "Running 114 tests using 1 worker\n", 0);
{
  const w = watchAsync(cLong, ["--max-loops", "10"]);
  const timer = setInterval(() => fs.appendFileSync(longTask, "  ok 1 test\n"), 150);
  const r = await w.done;
  clearInterval(timer);
  check("a long run whose log keeps changing: no report", r.out.startsWith("TIMEOUT"), r.out);
}

// 5. everything finished (a dev server keeps logging, and does not count)
const cDone = makeCase("done");
addAgent(cDone, "docs agent D", [userPrompt(60, "write docs"), said(20, "The docs pass is complete. Nothing is waiting on anyone, nothing is committed.")], 20);
addAgent(cDone, "fix agent FE", [userPrompt(70, "fix"), said(25, "I fixed the three bugs and the tests pass. The report is in notes.md.")], 25);
const server = addTask(cDone, "bsrv00001", '$ node --watch src/index.ts\n{"level":"info","msg":"api listening","port":3100}\n', 0);
{
  const w = watchAsync(cDone, ["--max-loops", "30", "--done-minutes", "0.02"]);
  const timer = setInterval(() => fs.appendFileSync(server, '{"level":"info","msg":"request","path":"/events"}\n'), 150);
  const r = await w.done;
  clearInterval(timer);
  check("everything finished, with a dev server still logging: DONE", r.out.startsWith("DONE") && oneLine(r.out), r.out);
}

// 7. waiting on the user
const cUser = makeCase("user");
const idUser = addAgent(cUser, "money agent M", [userPrompt(60, "go"), said(20, "Blocked: this needs the user to choose the deposit rule. I have nothing else to do.")], 20);
{
  const r = watchSync(cUser, ["--done-minutes", "0.02"]);
  check("every waiting agent waits on the user: IMPASSE", r.out.startsWith("IMPASSE user") && r.out.includes(idUser) && oneLine(r.out), r.out);
}

// --once on a fixture: a table, a verdict, and no state written
{
  const c = makeCase("once");
  addAgent(c, "fix agent FX", [userPrompt(25, "go"), toolUse(20, "toolu_once", "PowerShell", { command: "Remove-Item x" })], 20);
  const r = spawnSync(process.execPath, [...baseArgs(c), "--once"], { encoding: "utf8" });
  const j = spawnSync(process.execPath, [...baseArgs(c), "--once", "--json"], { encoding: "utf8" });
  let parsed = {};
  try {
    parsed = JSON.parse(j.stdout);
  } catch {}
  check("--once prints a table and the verdict, and writes no state", r.stdout.includes("AGENT") && r.stdout.includes("verdict now: STALL open-call") && parsed.verdict?.word === "STALL" && !fs.existsSync(c.state), (r.stdout || "").split("\n").slice(-1)[0]);
}

// 8. a second start while one is alive, the hook, and --stop
const cAlive = makeCase("already");
addAgent(cAlive, "fix agent FC", [userPrompt(60, "go"), said(40, "Waiting for task b9run0002 (the e2e suite).")], 40);
const aliveTask = addTask(cAlive, "b9run0002", "Running 50 tests using 1 worker\n", 0);
{
  const timer = setInterval(() => fs.appendFileSync(aliveTask, "  ok\n"), 150);
  const w = watchAsync(cAlive, ["--max-loops", "150"]);
  const up = await waitFor(() => readJson(cAlive.state).pid === w.child.pid, 5000);
  const r = watchSync(cAlive);
  check("a second start while one is alive: ALREADY", up && r.out.startsWith("ALREADY") && r.out.includes(String(w.child.pid)), r.out);

  const h = hook({ session_id: cAlive.sid, prompt: "start a long autonomous session", scratchpad_dir: cAlive.pad, cwd: "C:/App/CDP", hook_event_name: "UserPromptSubmit" });
  check("hook: a matching prompt while a watcher is alive says nothing", h.code === 0 && h.out === "", h.out);

  const s = spawnSync(process.execPath, [...baseArgs(cAlive), "--stop"], { encoding: "utf8" });
  const ended = await Promise.race([w.done.then(() => true), sleep(5000).then(() => false)]);
  check("--stop ends the watcher by its pid", s.stdout.startsWith("STOPPED") && ended && readJson(cAlive.state).pid === null, s.stdout.trim());
  clearInterval(timer);

  const h2 = hook({ session_id: cAlive.sid, prompt: "start a long autonomous session", scratchpad_dir: cAlive.pad });
  check("hook: after the stop, the same prompt asks for a start again", h2.out.includes(`--session ${cAlive.sid}`), h2.out.slice(0, 120));
}

// ---------------------------------------------------------------------------------------------
// hook cases

{
  const c = makeCase("hook");
  const base = { session_id: c.sid, transcript_path: "x.jsonl", cwd: "C:/App/CDP", hook_event_name: "UserPromptSubmit", scratchpad_dir: c.pad };
  const runs = [];
  const h1 = hook({ ...base, prompt: "Please start a long autonomous session and work through f9 and f10." });
  runs.push(h1);
  check("hook: a matching prompt gets the start command with the session id", h1.code === 0 && h1.out.includes("run_in_background") && h1.out.includes(`stall-watch.mjs" --session ${c.sid} --fresh`), h1.out.split("\n")[1] || h1.out);
  const h2 = hook({ ...base, prompt: "ok run a long autonomus sesion overnight, dont stop" });
  runs.push(h2);
  check("hook: a misspelled matching prompt gets the start command", h2.code === 0 && h2.out.includes(`--session ${c.sid}`), h2.out.slice(0, 120));
  const h3 = hook({ ...base, prompt: "fix the board drag bug and run the tests" });
  runs.push(h3);
  check("hook: a prompt that does not match says nothing", h3.code === 0 && h3.out === "", h3.out);
  const h4 = hook({ ...base, prompt: "<task-notification>\n<summary>long autonomous session agent finished</summary></task-notification>" });
  runs.push(h4);
  check("hook: a task notification is not taken for a request", h4.code === 0 && h4.out === "", h4.out);
  const h5 = hook("this is not json");
  runs.push(h5);
  check("hook: bad input exits 0 and says nothing", h5.code === 0 && h5.out === "", h5.out);
  const slow = runs.filter((r) => r.ms >= 1000);
  check(`hook: every run under 1 s (${runs.map((r) => r.ms).join(", ")} ms)`, !slow.length);
}

// ---------------------------------------------------------------------------------------------

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Fixtures: ${RUN}`);
process.exitCode = failed.length ? 1 : 0;
