/* We drive adp-gate-hook.mts the way Claude Code does, as a child process
   with one JSON input on stdin. The inputs are recorded ones, with the
   machine's paths swapped for placeholders. Each test gets its own home,
   temp dir, and project, so no test reads or writes a real gate record. */
import {afterAll, beforeEach, test} from "vitest";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.join(import.meta.dirname, "..", "..");
const HOOK = path.join(REPO, "scripts", "adp-gate-hook.mts");
const INPUTS = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "hook-inputs.json"), "utf8"));
const POSIX = process.platform !== "win32";
const TOOLS = ["edit", "write", "notebook", "subagentWrite"];

const sandbox = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "adp-gate-hook-")));
let n = 0, home = "", root = "", tmp = "", records = "";
beforeEach(() => {
  const dir = path.join(sandbox, String(n++));
  [home, root, tmp] = ["home", "project", "tmp"].map(d => path.join(dir, d));
  for (const d of [home, root, tmp]) fs.mkdirSync(d, {recursive: true});
  records = path.join(home, ".local", "state", "adp", "gate-records.jsonl");
});
afterAll(() => fs.rmSync(sandbox, {recursive: true, force: true}));

function send(stdin: string, extra: NodeJS.ProcessEnv = {}){
  const env = {...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp, CLAUDE_PROJECT_DIR: root,
    CLAUDE_CODE_SESSION_ATTENDED: "1", CLAUDE_CODE_TMPDIR: undefined, ...extra};
  const r = spawnSync(process.execPath, [HOOK], {input: stdin, env, encoding: "utf8"});
  return {status: r.status, stderr: r.stderr};
}

const fill = (v: any): any =>
  typeof v === "string" ? v.replaceAll("{ROOT}", root).replaceAll("{HOME}", home)
  : v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
  : v;
const hook = (name: string, change: object = {}, env: NodeJS.ProcessEnv = {}) => send(JSON.stringify({...fill(INPUTS[name]), ...change}), env);

const start = () => assert.equal(hook("skill").status, 0);
const signOff = (args = "4 yes, go") => hook("signOff", {command_args: args});
const writeTo = (file: string, env: NodeJS.ProcessEnv = {}) => hook("write", {tool_input: {file_path: file, content: "x"}}, env);

function denied(r: {status: number | null, stderr: string}, why: RegExp){
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, why);
}
const GATE = /no edit outside \.adp\/ until a person confirms the Phase 4 gate/;
const CLOSED = /no sign-off opens it/;

test.each(TOOLS)("before the Phase 4 sign-off, a recorded %s input is denied with the rule and the clearing action", name => {
  start();
  const r = hook(name);
  denied(r, GATE);
  assert.match(r.stderr, /ask the developer to type `\/adp-sign-off 4 yes`/);
});

test.each(TOOLS)("after the Phase 4 sign-off, a recorded %s input passes", name => {
  start();
  assert.equal(signOff().status, 0);
  assert.equal(hook(name).status, 0);
});

test.each(TOOLS)("with no active run, a recorded %s input passes", name => {
  assert.equal(hook(name).status, 0);
  // A run in another session is not this session's run.
  hook("skill", {session_id: "session-b"});
  assert.equal(hook(name).status, 0);
});

test("a typed start and a plugin-scoped start lock the session, and another skill does not", () => {
  hook("skill", {tool_input: {skill: "code-comments"}});
  hook("typedStart", {command_name: "code-comments"});
  assert.equal(fs.existsSync(records), false);
  hook("typedStart");
  denied(hook("edit"), GATE);
  hook("skill", {session_id: "b", tool_input: {skill: "auditable-dev-protocol:auditable-dev-protocol"}});
  denied(hook("edit", {session_id: "b"}), GATE);
});

test("only a Phase 4 sign-off in the same session, after the latest run start, opens the guard", () => {
  signOff();
  start();
  denied(hook("edit"), GATE);
  for (const p of [1, 2, 3, 5, 6, 7, 8, 9]) assert.equal(signOff(`${p} yes`).status, 0);
  denied(hook("edit"), GATE);
  hook("signOff", {session_id: "session-b"});
  denied(hook("edit"), GATE);
  signOff();
  assert.equal(hook("edit").status, 0);
  start();
  denied(hook("edit"), GATE);
});

test.each(["", " exactly what gaps exist with bash", " no, yes is not my answer", " yes?", " yesterday", " yes-and-no"])("the Phase 4 answer %j leaves the guard closed", answer => {
  start();
  assert.equal(signOff(`4${answer}`).status, 0);
  denied(hook("edit"), GATE);
});

test.each(["yes", "Yes, go ahead", "YES. Go", "yes\ngo"])("the Phase 4 answer %j opens the guard, and a later one without yes closes it", answer => {
  start();
  signOff(`4 ${answer}`);
  // An answer at another gate says nothing about Phase 4.
  signOff("5 what is left?");
  assert.equal(hook("edit").status, 0);
  signOff("4 stop");
  denied(hook("edit"), GATE);
});

test("a yes opens the guard after a question, and again after a stop", () => {
  start();
  signOff("4 exactly what gaps exist with bash");
  signOff("4 yes");
  assert.equal(hook("edit").status, 0);
  signOff("4 stop");
  signOff("4 yes");
  assert.equal(hook("edit").status, 0);
});

test("a plugin-scoped sign-off counts like the bare one", () => {
  start();
  assert.equal(hook("signOff", {command_name: "some-plugin:adp-sign-off"}).status, 0);
  assert.equal(hook("edit").status, 0);
});

test("a sign-off record holds the phase and the verbatim answer", () => {
  signOff('4 yes,  "go"\nthen stop');
  const r = JSON.parse(fs.readFileSync(records, "utf8"));
  assert.deepEqual({...r, at: ""}, {type: "sign-off", session_id: "session-a", at: "", phase: 4, answer: 'yes,  "go"\nthen stop'});
  assert.ok(!Number.isNaN(Date.parse(r.at)));
  if (POSIX) assert.equal(fs.statSync(records).mode & 0o777, 0o600);
});

test("a malformed sign-off is blocked with the usage line and records nothing", () => {
  for (const args of ["", "yes", "0 yes", "10 yes", "4yes", "4 " + "x".repeat(2001)]) denied(signOff(args), /usage: \/adp-sign-off/);
  assert.equal(fs.existsSync(records), false);
});

// The recorded sign-off input comes from a claude -p run, so the attended
// mark is all that separates it from a typed one.
test("a sign-off from a session that is not marked attended is blocked and records nothing", () => {
  start();
  const before = fs.readFileSync(records, "utf8");
  for (const v of ["0", "", undefined]) denied(hook("signOff", {}, {CLAUDE_CODE_SESSION_ATTENDED: v}), /A person must type it/);
  assert.equal(fs.readFileSync(records, "utf8"), before);
  denied(hook("edit"), GATE);
});

// The model writes the audit log and can call the Skill tool, so neither one
// may count as the developer's answer.
test("a model-written Authorized by line or a model's Skill call does not open the guard", () => {
  start();
  const log = path.join(root, ".adp", "t", "audit-log.md");
  fs.mkdirSync(path.dirname(log), {recursive: true});
  fs.writeFileSync(log, '**Authorized by:** russbeye at the Phase 4 gate, verbatim "yes"   **Date:** 2026-12-19\n');
  hook("skill", {tool_input: {skill: "adp-sign-off", args: "4 yes"}});
  denied(hook("edit"), GATE);
});

test("the audit log, session scratch, and auto-memory stay open before the gate", () => {
  start();
  assert.equal(writeTo(path.join(root, ".adp", "t", "audit-log.md")).status, 0);
  assert.equal(writeTo(path.join(home, ".claude", "projects", "p", "memory", "note.md")).status, 0);
  const name = POSIX ? `claude-${process.getuid!()}` : "claude";
  const base = process.platform === "darwin" ? "/private/tmp" : tmp;
  assert.equal(writeTo(path.join(base, name, "s", "probe.ts")).status, 0);
  // Claude Code moves its temp folder when this variable is set.
  const moved = path.join(tmp, "moved");
  const probe = path.join(moved, name, "s", "probe.ts");
  denied(writeTo(probe), GATE);
  assert.equal(writeTo(probe, {CLAUDE_CODE_TMPDIR: moved}).status, 0);
});

test("paths that only look like the open folders are denied", () => {
  start();
  for (const p of [[root, ".adp-evil", "x"], [root, ".adp"], [root, "src", ".adp", "x"], [tmp, "x"], [tmp, "claude-x", "x"],
    [home, ".claude", "projects", "p", "x"], [home, ".claude", "projects", "memory", "x"], [home, ".claude", "CLAUDE.md"]])
    denied(writeTo(path.join(...p)), GATE);
});

test("a path with a .. segment or a relative path is denied", () => {
  start();
  denied(writeTo(`${root}/.adp/../src/x.ts`), /absolute path/);
  denied(writeTo(".adp/x.md"), /absolute path/);
});

test.runIf(POSIX)("no symlink carries a write out of .adp/", () => {
  start();
  const adp = path.join(root, ".adp"), src = path.join(root, "src");
  fs.mkdirSync(adp);
  fs.mkdirSync(src);
  fs.symlinkSync(src, path.join(adp, "dir"));
  fs.symlinkSync(path.join(src, "new.ts"), path.join(adp, "dangling"));
  denied(writeTo(path.join(adp, "dir", "x.ts")), GATE);
  denied(writeTo(path.join(adp, "dangling")), GATE);
  fs.rmSync(adp, {recursive: true});
  fs.symlinkSync(src, adp);
  denied(writeTo(path.join(adp, "x.ts")), GATE);
});

test("no sign-off opens the files that control the guard", () => {
  start();
  signOff();
  const files = [records, HOOK];
  for (const dir of [home, root])
    files.push(...["settings.json", "settings.local.json", path.join("skills", "adp-sign-off", "SKILL.md")].map(f => path.join(dir, ".claude", f)));
  for (const f of files) denied(writeTo(f), CLOSED);
  assert.equal(writeTo(path.join(root, ".claude", "other.json")).status, 0);
  if (POSIX){
    fs.symlinkSync(records, path.join(root, "link"));
    denied(writeTo(path.join(root, "link")), CLOSED);
  }
});

test("with no active run, the files that control the guard pass", () => {
  hook("skill", {session_id: "session-b"});
  for (const f of [records, HOOK, path.join(home, ".claude", "settings.json"), path.join(root, ".claude", "settings.local.json")])
    assert.equal(writeTo(f).status, 0, f);
});

test("a corrupt, unknown, or unreadable gate record denies the call and names the line", () => {
  start();
  signOff();
  const good = fs.readFileSync(records, "utf8");
  for (const bad of ["{", "null", '{"type":"other","session_id":"session-a"}', '{"type":"sign-off","session_id":"session-a"}']){
    fs.writeFileSync(records, `${good}${bad}\n`);
    denied(hook("edit"), /gate-records\.jsonl line 3 is not a gate record/);
  }
  fs.rmSync(records);
  fs.mkdirSync(records);
  denied(hook("edit"), /gate state cannot be read/);
});

test("a run start that cannot be recorded blocks the skill", () => {
  fs.writeFileSync(path.join(home, ".local"), "");
  denied(hook("skill"), /gate state cannot be read/);
});

test("an input that does not parse or lacks a field is denied", () => {
  start();
  denied(send(""), /gate state cannot be read/);
  denied(send("null"), /hook_event_name/);
  denied(hook("edit", {session_id: undefined}), /session_id/);
  denied(hook("edit", {tool_input: {}}), /target path/);
  denied(hook("notebook", {tool_input: {file_path: path.join(root, ".adp", "x")}}), /target path/);
});

// Claude Code lets a call through when a hook fails for any reason but exit
// 2, unless the settings entry says onFailure block. So an entry in the
// README without that field would fail open.
test("every README settings entry blocks on failure, names the real script, and covers the three edit tools and the Skill tool", () => {
  const readme = fs.readFileSync(path.join(REPO, "README.md"), "utf8");
  const blocks = [...readme.matchAll(/```json\n([\s\S]*?)```/g)].map(m => JSON.parse(m[1])).filter(b => b.hooks);
  assert.equal(blocks.length, 2, "one block for each install level");
  for (const {hooks} of blocks){
    assert.deepEqual(hooks.PreToolUse.map((e: any) => e.matcher), ["Edit|Write|NotebookEdit|Skill"]);
    assert.equal(hooks.UserPromptExpansion.length, 1);
    const re = new RegExp(hooks.UserPromptExpansion[0].matcher);
    for (const c of ["adp-sign-off", "some-plugin:adp-sign-off", "auditable-dev-protocol", "auditable-dev-protocol:auditable-dev-protocol"]) assert.ok(re.test(c), c);
    assert.ok(!re.test("code-review"));
    for (const h of [...hooks.PreToolUse, ...hooks.UserPromptExpansion].flatMap((e: any) => e.hooks)){
      assert.equal(h.onFailure, "block");
      assert.equal(h.timeout, 10);
      assert.match(h.command, /auditable-dev-protocol\/scripts\/adp-gate-hook\.mts"?$/);
    }
  }
});

test("the model cannot invoke the sign-off skill", () => {
  const skill = fs.readFileSync(path.join(REPO, "skills", "adp-sign-off", "SKILL.md"), "utf8");
  assert.match(skill.split("---")[1], /^name: adp-sign-off$/m);
  assert.match(skill.split("---")[1], /^disable-model-invocation: true$/m);
});
