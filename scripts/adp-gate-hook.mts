/* Claude Code hook that holds a run to the rules in adp-rules.json. The rule
   that people feel most keeps implementation edits behind the Phase 4 gate.

   Usage: register it in a settings file, as the README shows. Claude Code
   sends one JSON input on stdin.

   Exit codes:
     0  the call may go on
     2  the call is blocked, with the reason on stderr

   This script owns everything that touches the machine. It keeps the gate
   records, it finds out which file an edit would really change, and it
   checks that a person typed a sign-off. adp-rules.mts makes the decision
   from those facts. We never read the transcript or the audit log, because
   the model writes both.

   Warning: do not import anything from this repo at the top of this file. A
   broken file would then stop the hook before it runs, and Claude Code would
   block every edit in every session. We load the rules inside the error
   handler, where a broken file only stops a run. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {GateRecord, PathClass, Rules} from "./adp-rules.mts";

const USAGE = "usage: /adp-sign-off <phase 1-9> <answer>, or /adp-sign-off pr after the PR opens, or /adp-sign-off merge after it merges";
const MAX_ANSWER = 2000;

type RuleModule = typeof import("./adp-rules.mts");

class Blocked extends Error {}

const home = os.homedir();
const RECORDS = path.join(home, ".local", "state", "adp", "gate-records.jsonl");
const RULES = path.join(import.meta.dirname, "adp-rules.json");

function text(v: unknown, name: string): string {
  if (typeof v !== "string" || !v) throw new Error(`the hook input has no ${name}`);
  return v;
}

function append(record: GateRecord){
  fs.mkdirSync(path.dirname(RECORDS), {recursive: true, mode: 0o700});
  fs.appendFileSync(RECORDS, JSON.stringify(record) + "\n", {mode: 0o600});
}

function readRecords(): GateRecord[] {
  let raw: string;
  try {
    raw = fs.readFileSync(RECORDS, "utf8");
  } catch (e: any) {
    // A run start that cannot be recorded blocks the skill, so a missing
    // file means that no run ever started.
    if (e.code === "ENOENT") return [];
    throw e;
  }
  return raw.split("\n").flatMap((line, i) => {
    if (!line) return [];
    let r: any;
    try { r = JSON.parse(line); } catch { r = null; }
    const known = ["run-start", "pr-open", "merge"].includes(r?.type) || (r?.type === "sign-off" && Number.isInteger(r.phase));
    if (!known || typeof r.session_id !== "string")
      throw new Error(`${RECORDS} line ${i + 1} is not a gate record. The developer must repair or remove that line`);
    return [r as GateRecord];
  });
}

/* The path a write would really land on. The file may not exist yet, so we
   resolve its nearest existing ancestor. A dangling symlink needs its own
   step, because realpath reports it as missing while a write follows it. */
function real(p: string, hops = 0): string {
  try {
    return fs.realpathSync.native(p);
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
  }
  const parent = path.dirname(p);
  if (parent === p) return p;
  if (fs.lstatSync(p, {throwIfNoEntry: false})?.isSymbolicLink()){
    if (hops > 20) throw new Error(`too many symlinks at ${p}`);
    return real(path.resolve(real(parent, hops + 1), fs.readlinkSync(p)), hops + 1);
  }
  return path.join(real(parent, hops), path.basename(p));
}

// The path segments from dir down to p, or null when p is not inside dir.
function inside(dir: string, p: string): string[] | null {
  const rel = path.relative(dir, p);
  return !rel || path.isAbsolute(rel) || rel.split(path.sep)[0] === ".." ? null : rel.split(path.sep);
}

// Claude Code's temp folder, where each session keeps its scratchpad. On
// macOS it sits under /tmp, and os.tmpdir() names a different folder there.
function scratch(): string {
  const base = process.env.CLAUDE_CODE_TMPDIR || (process.platform === "darwin" ? "/tmp" : os.tmpdir());
  const uid = process.getuid?.();
  return path.join(real(base), uid === undefined ? "claude" : `claude-${uid}`);
}

// What each base name in a path pattern stands for. We resolve the base and
// not the names after it. A .adp folder swapped for a symlink then stops
// matching and opens nothing.
function base(name: string, root: string): string {
  switch (name){
    case "root": return real(root);
    case "home": return real(home);
    case "projects": return real(path.join(home, ".claude", "projects"));
    case "scratch": return scratch();
    case "scripts": return import.meta.dirname;
    case "records": return RECORDS;
    default: throw new Error(`the rules name an unknown folder {${name}}`);
  }
}

function fits(pattern: string, target: string, root: string): boolean {
  const [first, ...rest] = pattern.split("/");
  const dir = base(first.slice(1, -1), root);
  // A pattern without "/**" is one file. That file may itself be a symlink,
  // so we compare the place where it really is.
  if (rest.at(-1) !== "**") return real(path.join(dir, ...rest)) === target;
  const names = rest.slice(0, -1);
  const below = inside(dir, target);
  return !!below && below.length > names.length && names.every((n, i) => n === "*" || n === below[i]);
}

function pathClass(rules: Rules, given: string, root: string): PathClass {
  // The kernel resolves ".." after it follows a symlink, and path.resolve
  // does so before. We refuse the paths where the two could disagree.
  if (!path.isAbsolute(given) || given.split(/[\\/]/).includes("..")) return "malformed";
  const target = real(given);
  return rules.pathClasses.find(c => c.paths.some(p => fits(p, target, root)))?.id ?? "source";
}

async function loadRules(): Promise<{lib: RuleModule; rules: Rules}> {
  try {
    const lib = await import("./adp-rules.mts");
    return {lib, rules: lib.loadRules(fs.readFileSync(RULES, "utf8"))};
  } catch (e: any) {
    throw new Blocked(`the rules cannot be read, so the call is denied.\n${e?.message ?? e}.\nTo clear this, ask the developer to restore ${RULES} and adp-rules.mts beside it.`);
  }
}

function signOff(args: unknown, session: string, at: string, {lib, rules}: {lib: RuleModule; rules: Rules}, state: string){
  // A headless run expands the command too, so the model could sign off its
  // own session with claude -p. Claude Code sets this variable itself and
  // overwrites a caller's value. A missing value counts as unattended.
  if (process.env.CLAUDE_CODE_SESSION_ATTENDED !== "1")
    throw new Blocked("no sign-off recorded. A person must type it in an interactive Claude Code session, and this session is not marked as one.");
  const given = typeof args === "string" ? args.trim() : "";
  const form = given.toLowerCase();
  if (form === "pr" || form === "merge"){
    const record: GateRecord = {type: form === "pr" ? "pr-open" : "merge", session_id: session, at};
    // A mark that changes nothing would look as if it had worked.
    if (lib.nextState(rules, state, record) === state){
      const from = rules.transitions.filter(t => t.record === record.type).flatMap(t => t.from).join(" or ");
      throw new Blocked(`nothing recorded. This session is in the state ${state}, and /adp-sign-off ${form} counts only in the state ${from}.`);
    }
    return append(record);
  }
  const m = /^([1-9])(?:\s+([\s\S]*))?$/.exec(given);
  if (!m) throw new Blocked(`no sign-off recorded. ${USAGE}`);
  const answer = m[2] ?? "";
  // A cut answer would not be verbatim, so we refuse a long one whole.
  if (answer.length > MAX_ANSWER) throw new Blocked(`no sign-off recorded. The answer is over ${MAX_ANSWER} characters. ${USAGE}`);
  append({type: "sign-off", session_id: session, at, phase: Number(m[1]), answer});
}

async function run(input: any){
  const event = text(input?.hook_event_name, "hook_event_name");
  const session = text(input.session_id, "session_id");
  const at = new Date().toISOString();
  const records = readRecords().filter(r => r.session_id === session);
  // Outside a run every tool call passes, so we let it go before we load the
  // rules. A broken rule file then stops no edit outside a run. A skill call
  // goes on, because it can start a run.
  if (event === "PreToolUse" && input.tool_name !== "Skill" && !records.some(r => r.type === "run-start")) return;

  const loaded = await loadRules();
  const {lib, rules} = loaded;
  const state = lib.stateOf(rules, records);
  const {action, target} = lib.classify(rules, input);
  const kind = target === undefined ? undefined : pathClass(rules, target, text(process.env.CLAUDE_PROJECT_DIR || input.cwd, "cwd"));
  const d = lib.decide(rules, action, kind, state);
  if (!d.allow){
    const what = target ?? [event, input.tool_name].filter(Boolean).join(" ");
    throw new Blocked(`${d.reason}\nDenied: ${what}\nRule: ${d.rule}, in the state ${state}\nTo clear this, ${d.clear}`);
  }
  if (action === "start-run") append({type: "run-start", session_id: session, at});
  if (action === "answer-gate") signOff(input.command_args, session, at, loaded, state);
}

// Claude Code blocks a call only on exit 2, and any other failure lets the
// call through. So every error in here ends in exit 2.
try {
  await run(JSON.parse(fs.readFileSync(0, "utf8")));
} catch (e: any) {
  const reason = e instanceof Blocked ? e.message
    : `the gate state cannot be read, so the call is denied.\n${e?.message ?? e}.\nTo clear this, ask the developer to fix the cause.`;
  process.stderr.write(`ADP edit guard: ${reason}\n`);
  process.exitCode = 2;
}
