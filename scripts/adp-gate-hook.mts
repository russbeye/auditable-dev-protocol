/* Claude Code hook that keeps implementation edits behind the Phase 4 gate.

   Usage: register it in a settings file, as the README shows. Claude Code
   sends one JSON input on stdin.

   Exit codes:
     0  the call may go on
     2  the call is blocked, with the reason on stderr

   One script serves three moments. It records when the protocol skill
   starts, it records each /adp-sign-off that the developer types, and it
   decides each Edit, Write, and NotebookEdit call. The decision reads only
   those records. We never read the transcript or the audit log, because the
   model writes both.

   The script imports nothing from this repo, so a broken file elsewhere
   cannot stop the guard. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const USAGE = "usage: /adp-sign-off <phase 1-9> <answer>";
const MAX_ANSWER = 2000;

type GateRecord =
  | {type: "run-start"; session_id: string; at: string}
  | {type: "sign-off"; session_id: string; at: string; phase: number; answer: string};

class Blocked extends Error {}

const home = os.homedir();
const RECORDS = path.join(home, ".local", "state", "adp", "gate-records.jsonl");

function text(v: unknown, name: string): string {
  if (typeof v !== "string" || !v) throw new Error(`the hook input has no ${name}`);
  return v;
}

// A plugin install names the skill with the plugin's prefix.
const isProtocol = (name: string) => /^\/?(.+:)?auditable-dev-protocol$/.test(name);
const isSignOff = (name: string) => /^\/?(.+:)?adp-sign-off$/.test(name);

// We do not judge what an answer means. The developer opens the guard with
// the word yes at the start, and any other answer keeps it closed.
const opens = (answer: string) => /^yes(?=[\s,.!;:]|$)/i.test(answer);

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
    const known = r?.type === "run-start" || (r?.type === "sign-off" && Number.isInteger(r.phase));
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

// The files that could switch the guard off. No sign-off opens them.
function isProtected(target: string, root: string): boolean {
  return [
    RECORDS,
    import.meta.filename,
    ...[home, root].flatMap(dir => [
      path.join(dir, ".claude", "settings.json"),
      path.join(dir, ".claude", "settings.local.json"),
      path.join(dir, ".claude", "skills", "adp-sign-off", "SKILL.md"),
    ]),
  ].some(p => real(p) === target);
}

// Claude Code's temp folder, where each session keeps its scratchpad. On
// macOS it sits under /tmp, and os.tmpdir() names a different folder there.
function scratch(): string {
  const base = process.env.CLAUDE_CODE_TMPDIR || (process.platform === "darwin" ? "/tmp" : os.tmpdir());
  const uid = process.getuid?.();
  return path.join(real(base), uid === undefined ? "claude" : `claude-${uid}`);
}

// The audit log, session scratch, and auto-memory hold a run's notes and
// proofs, so they stay open before the gate. We resolve only the parent of
// .adp and of the scratch folder. Either one swapped for a symlink then
// stops matching and opens nothing.
function isNotes(target: string, root: string): boolean {
  if (inside(path.join(real(root), ".adp"), target)) return true;
  if (inside(scratch(), target)) return true;
  const memory = inside(real(path.join(home, ".claude", "projects")), target);
  return !!memory && memory.length > 2 && memory[1] === "memory";
}

function guard(input: any, session: string){
  const records = readRecords().filter(r => r.session_id === session);
  const start = records.findLastIndex(r => r.type === "run-start");
  if (start < 0) return;

  const given = text(input.tool_input?.[input.tool_name === "NotebookEdit" ? "notebook_path" : "file_path"], "target path");
  // The kernel resolves ".." after it follows a symlink, and path.resolve
  // does so before. We refuse the paths where the two could disagree.
  if (!path.isAbsolute(given) || given.split(/[\\/]/).includes(".."))
    throw new Blocked(`the target must be an absolute path with no ".." in it.\nDenied: ${given}\nTo clear this, send the same edit with the full path.`);

  const root = text(process.env.CLAUDE_PROJECT_DIR || input.cwd, "cwd");
  const target = real(given);
  if (isProtected(target, root))
    throw new Blocked(`this file controls the guard, and no sign-off opens it.\nDenied: ${given}\nTo clear this, ask the developer to make the change by hand.`);
  if (isNotes(target, root)) return;
  // The latest Phase 4 answer decides, so the developer can also close the guard.
  const last = records.slice(start).findLast(r => r.type === "sign-off" && r.phase === 4);
  if (last?.type === "sign-off" && opens(last.answer)) return;
  throw new Blocked(`no edit outside .adp/ until a person confirms the Phase 4 gate.
Denied: ${given}
To clear this, ask the Phase 4 gate question, then ask the developer to type \`/adp-sign-off 4 yes\`. Only an answer that starts with the word yes opens the guard.
Do not make the same change through Bash or another tool. That breaks the same rule.`);
}

function signOff(args: unknown, session: string, at: string){
  // A headless run expands the command too, so the model could sign off its
  // own session with claude -p. Claude Code sets this variable itself and
  // overwrites a caller's value. A missing value counts as unattended.
  if (process.env.CLAUDE_CODE_SESSION_ATTENDED !== "1")
    throw new Blocked("no sign-off recorded. A person must type it in an interactive Claude Code session, and this session is not marked as one.");
  const m = /^([1-9])(?:\s+([\s\S]*))?$/.exec(typeof args === "string" ? args.trim() : "");
  if (!m) throw new Blocked(`no sign-off recorded. ${USAGE}`);
  const answer = m[2] ?? "";
  // A cut answer would not be verbatim, so we refuse a long one whole.
  if (answer.length > MAX_ANSWER) throw new Blocked(`no sign-off recorded. The answer is over ${MAX_ANSWER} characters. ${USAGE}`);
  append({type: "sign-off", session_id: session, at, phase: Number(m[1]), answer});
}

function run(input: any){
  const event = text(input?.hook_event_name, "hook_event_name");
  const session = text(input.session_id, "session_id");
  const at = new Date().toISOString();
  if (event === "UserPromptExpansion"){
    const name = text(input.command_name, "command_name");
    if (isProtocol(name)) append({type: "run-start", session_id: session, at});
    else if (isSignOff(name)) signOff(input.command_args, session, at);
  } else if (event === "PreToolUse"){
    const tool = text(input.tool_name, "tool_name");
    if (tool === "Skill"){
      if (isProtocol(text(input.tool_input?.skill, "skill name"))) append({type: "run-start", session_id: session, at});
    } else if (["Edit", "Write", "NotebookEdit"].includes(tool)) guard(input, session);
  }
}

// Claude Code blocks a call only on exit 2, and any other failure lets the
// call through. So every error in here ends in exit 2.
try {
  run(JSON.parse(fs.readFileSync(0, "utf8")));
} catch (e: any) {
  const reason = e instanceof Blocked ? e.message
    : `the gate state cannot be read, so the call is denied.\n${e?.message ?? e}.\nTo clear this, ask the developer to fix the cause.`;
  process.stderr.write(`ADP edit guard: ${reason}\n`);
  process.exitCode = 2;
}
