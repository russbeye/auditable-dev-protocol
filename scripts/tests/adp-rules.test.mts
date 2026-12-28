/* The rules of the edit guard, in two layers. The first layer calls the pure
   module, so it can try every action in every state without a process. The
   second layer runs the hook in a sandbox, next to a byte copy of the guard
   from before the rules were data. The two must agree on every input that
   both of them know. */
import {afterAll, beforeEach, test} from "vitest";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {classify, decide, loadRules, nextState, PATH_CLASSES, stateOf} from "../adp-rules.mts";
import type {GateRecord, PathClass} from "../adp-rules.mts";
import {generate} from "../gen-action-rules.mts";

const REPO = path.join(import.meta.dirname, "..", "..");
const SCRIPTS = path.join(REPO, "scripts");
const FIXTURES = path.join(import.meta.dirname, "fixtures");
const HOOK = path.join(SCRIPTS, "adp-gate-hook.mts");
const OLD_HOOK = path.join(FIXTURES, "gate-hook-839f600.mts");
const read = (...p: string[]) => fs.readFileSync(path.join(...p), "utf8");
const SOURCE = read(SCRIPTS, "adp-rules.json");
const RULES = loadRules(SOURCE);
const NAMES = JSON.parse(read(FIXTURES, "hook-names.json"));
const INPUTS = JSON.parse(read(FIXTURES, "hook-inputs.json"));
const POSIX = process.platform !== "win32";

const STATES = ["no-run", "planning", "implementation", "pr-review", "post-merge"];
const at = "2026-12-27T00:00:00.000Z", session_id = "session-a";
const start: GateRecord = {type: "run-start", session_id, at};
const pr: GateRecord = {type: "pr-open", session_id, at};
const merge: GateRecord = {type: "merge", session_id, at};
const sign = (answer: string, phase = 4): GateRecord => ({type: "sign-off", session_id, at, phase, answer});

// ---- classify

const LITERAL = {file_path: "/x", notebook_path: "/x", skill: "some-skill"};
const actionOf = (input: object) => classify(RULES, input).action;
const toolAction = (tool_name: string, tool_input: object = LITERAL) => actionOf({hook_event_name: "PreToolUse", tool_name, tool_input});

test("every hook event in the docs has an action", () => {
  assert.equal(NAMES.events.length, 35);
  for (const e of NAMES.events) assert.notEqual(actionOf({hook_event_name: e, tool_name: "Read", command_name: "x"}), "unknown", e);
});

test("every tool in the docs has an action", () => {
  assert.equal(NAMES.tools.length, 59);
  for (const t of NAMES.tools) assert.notEqual(toolAction(t), "unknown", t);
});

test("a tool or an event that no action names is unknown", () => {
  for (const t of ["MultiEdit", "edit", "lens_run", "mcp_x", "constructor", "Edit "]) assert.equal(toolAction(t), "unknown", t);
  assert.equal(actionOf({hook_event_name: "PreEverything"}), "unknown");
});

test("the inputs that the guard acts on get the right action", () => {
  for (const t of ["Edit", "Write", "NotebookEdit"]) assert.equal(toolAction(t), "edit-file");
  assert.equal(toolAction("mcp__lens__lens_run"), "call-mcp");
  assert.equal(toolAction("Bash"), "run-command");
  for (const s of ["auditable-dev-protocol", "/auditable-dev-protocol", "a:b:auditable-dev-protocol"]){
    assert.equal(toolAction("Skill", {skill: s}), "start-run", s);
    assert.equal(actionOf({hook_event_name: "UserPromptExpansion", command_name: s}), "start-run", s);
  }
  for (const s of ["x-auditable-dev-protocol", ":auditable-dev-protocol", "auditable-dev-protocol-2", "code-comments"])
    assert.equal(toolAction("Skill", {skill: s}), "load-skill", s);
  assert.equal(actionOf({hook_event_name: "UserPromptExpansion", command_name: "p:adp-sign-off"}), "answer-gate");
  // The model can call the Skill tool, so that call never answers a gate.
  assert.equal(toolAction("Skill", {skill: "adp-sign-off"}), "load-skill");
});

test("an edit takes its target from the field of its own tool", () => {
  const target = (tool_name: string, tool_input: object) => classify(RULES, {hook_event_name: "PreToolUse", tool_name, tool_input}).target;
  assert.equal(target("Write", {file_path: "/a", notebook_path: "/b"}), "/a");
  assert.equal(target("NotebookEdit", {file_path: "/a", notebook_path: "/b"}), "/b");
  assert.throws(() => target("NotebookEdit", {file_path: "/a"}), /target path/);
  assert.throws(() => toolAction("Skill", {}), /skill name/);
  assert.throws(() => actionOf({hook_event_name: "PreToolUse"}), /tool_name/);
});

// ---- decide

const DENIED: Record<string, string[]> = {
  "edit-file malformed": ["planning", "implementation", "pr-review", "post-merge"],
  "edit-file control": ["planning", "implementation", "pr-review", "post-merge"],
  "edit-file source": ["planning", "post-merge"],
  "unknown": ["planning", "implementation", "pr-review", "post-merge"],
};

test("each action in each state gets the decision of the table", () => {
  let cells = 0;
  for (const a of RULES.actions) for (const c of a.id === "edit-file" ? PATH_CLASSES : [undefined]) for (const s of STATES){
    const key = c ? `${a.id} ${c}` : a.id;
    const d = decide(RULES, a.id, c, s);
    assert.equal(d.allow, !DENIED[key]?.includes(s), `${key} in ${s}`);
    if (!d.allow) assert.ok(d.reason && d.clear, `${key} in ${s} says why and what clears it`);
    cells++;
  }
  assert.equal(cells, (RULES.actions.length + 3) * STATES.length);
});

test("a case that no rule covers throws and never allows", () => {
  assert.throws(() => decide(RULES, "edit-file", undefined, "planning"), /no rule covers edit-file/);
  assert.throws(() => decide(RULES, "nothing", undefined, "planning"), /no rule covers nothing/);
  assert.throws(() => decide(RULES, "edit-file", "source", "elsewhere"), /does not know the state/);
});

test("a decision changes neither the rules nor the next decision", () => {
  const before = JSON.stringify(RULES);
  const first = decide(RULES, "edit-file", "source", "planning");
  classify(RULES, INPUTS.edit);
  stateOf(RULES, [start, sign("yes"), pr, merge]);
  assert.deepEqual(decide(RULES, "edit-file", "source", "planning"), first);
  assert.equal(JSON.stringify(RULES), before);
});

// ---- stateOf

test.each<[string, [GateRecord, string][]]>([
  ["a whole run", [[start, "planning"], [sign("ok", 1), "planning"], [sign("yes"), "implementation"], [sign("yes", 7), "implementation"],
    [pr, "pr-review"], [merge, "post-merge"], [start, "planning"]]],
  ["a yes before the run starts", [[sign("yes"), "no-run"], [start, "planning"]]],
  ["a PR or a merge with no run or no Phase 4 yes", [[pr, "no-run"], [merge, "no-run"], [start, "planning"], [pr, "planning"], [merge, "planning"]]],
  ["a merge with no PR record", [[start, "planning"], [sign("yes"), "implementation"], [merge, "post-merge"]]],
  ["a stop and a new yes", [[start, "planning"], [sign("yes"), "implementation"], [sign("stop"), "planning"], [sign("yes"), "implementation"],
    [pr, "pr-review"], [sign("yes"), "pr-review"], [sign("wait"), "planning"], [pr, "planning"]]],
  ["a yes after the merge", [[start, "planning"], [sign("yes"), "implementation"], [merge, "post-merge"], [sign("yes"), "post-merge"],
    [pr, "post-merge"], [sign("stop"), "post-merge"], [start, "planning"]]],
  ["a new run start in the middle", [[start, "planning"], [sign("yes"), "implementation"], [start, "planning"], [sign("yes"), "implementation"],
    [pr, "pr-review"], [start, "planning"]]],
])("the replay of %s gives the state after each record", (_, steps) => {
  const records = steps.map(s => s[0]);
  steps.forEach(([, want], i) => assert.equal(stateOf(RULES, records.slice(0, i + 1)), want, `after record ${i + 1}`));
});

test("every state but no-run names the record that enters it", () => {
  assert.deepEqual(RULES.states.map(s => s.id), STATES);
  for (const s of STATES.slice(1)) assert.ok(RULES.transitions.some(t => t.to === s), s);
  assert.equal(nextState(RULES, "no-run", {type: "sign-off", session_id, at, phase: 4} as GateRecord), "no-run");
});

test("a review fix is open in PR review and closed before Phase 4, and a post-merge note is open", () => {
  const allowed = (c: PathClass, records: GateRecord[]) => decide(RULES, "edit-file", c, stateOf(RULES, records)).allow;
  assert.equal(allowed("source", [start, sign("yes"), pr]), true);
  assert.equal(allowed("source", [start, pr]), false);
  assert.equal(allowed("notes", [start, sign("yes"), pr, merge]), true);
  assert.equal(allowed("source", [start, sign("yes"), pr, merge]), false);
});

// ---- loadRules

const rule = (r: any, id: string) => r.rules.find((x: any) => x.id === id);
const action = (r: any, id: string) => r.actions.find((x: any) => x.id === id);
test.each<[string, (r: any) => void, RegExp]>([
  ["an unknown top field", r => { r.extra = 1; }, /unknown field extra/],
  ["no transitions", r => { delete r.transitions; }, /has no transitions/],
  ["an unknown rule field", r => { rule(r, "edit-source").unless = "x"; }, /unknown field unless/],
  ["an unknown action in a rule", r => { rule(r, "read").action = "raed"; }, /unknown value raed/],
  ["an unknown state in a rule", r => { rule(r, "read").allow[1] = "plan"; }, /unknown value plan/],
  ["an unknown path class in a rule", r => { rule(r, "edit-source").path = "src"; }, /unknown value src/],
  ["a state that a rule leaves out", r => { rule(r, "read").allow.pop(); }, /rule read does not say what happens in post-merge/],
  ["a state that a rule both allows and denies", r => { rule(r, "edit-source").allow.push("planning"); }, /holds planning twice/],
  ["a denial with no clearing action", r => { rule(r, "edit-source").deny[0].clear = " "; }, /clearing action of rule edit-source/],
  ["a denial with no reason", r => { delete rule(r, "edit-source").deny[0].reason; }, /has no reason/],
  ["a rule that denies outside a run", r => { const x = rule(r, "unknown"); x.allow = []; x.deny[0].states = STATES; }, /denies in no-run/],
  ["a missing rule", r => { r.rules = r.rules.filter((x: any) => x.id !== "edit-control-file"); }, /no rule covers edit-file on control/],
  ["two rules for one case", r => { r.rules.push({...rule(r, "edit-source"), id: "again"}); }, /rules holds edit-file on source twice/],
  ["a rule for a case that cannot happen", r => { r.rules.push({...rule(r, "read"), id: "again", path: "notes"}); }, /which cannot happen/],
  ["two rules with one id", r => { rule(r, "read").id = "compact"; }, /rule ids holds compact twice/],
  ["one tool in two actions", r => { action(r, "read").match[0].tools.push("Edit"); }, /the matches holds PreToolUse Edit/],
  ["an unknown match field", r => { action(r, "read").match[0].tool = "x"; }, /unknown field tool/],
  ["a PreToolUse match with no tools", r => { delete action(r, "read").match[0].tools; }, /must name tools for PreToolUse/],
  ["an edit match with no path field", r => { delete action(r, "edit-file").match[1].path; }, /only some of its matches/],
  ["no unknown action", r => { r.actions.pop(); r.rules.pop(); }, /actions has no unknown/],
  ["two transitions for one record and state", r => { r.transitions.push({record: "merge", from: ["pr-review"], to: "planning"}); }, /transitions holds merge from pr-review twice/],
  ["a transition to an unknown state", r => { r.transitions[0].to = "x"; }, /unknown value x/],
  ["a transition on an unknown record", r => { r.transitions[0].record = "audit-log"; }, /unknown record audit-log/],
  ["a sign-off transition with no phase", r => { delete r.transitions[1].phase; }, /needs a phase/],
  ["a transition back to no-run", r => { r.transitions[4].to = "no-run"; }, /leads back to no-run/],
  ["no run-start transition", r => { r.transitions.shift(); }, /a run start in no-run leaves the session in no-run/],
  ["a run-start transition from no state", r => { r.transitions[0].from = []; }, /a run start in no-run leaves the session in no-run/],
  ["a run-start transition that leaves out no-run", r => { r.transitions[0].from.shift(); }, /a run start in no-run leaves the session in no-run/],
  ["a run-start transition that leaves out implementation", r => { r.transitions[0].from.splice(2, 1); }, /run-start in implementation leaves edits open/],
  ["a run start that opens edits", r => { r.transitions[0].to = "implementation"; }, /run-start in no-run leaves edits open/],
  ["no transition for a Phase 4 answer without yes", r => { r.transitions.splice(2, 1); }, /sign-off 4 other in implementation leaves edits open/],
  ["a Phase 4 answer without yes that forgets PR review", r => { r.transitions[2].from.pop(); }, /sign-off 4 other in pr-review leaves edits open/],
  ["no merge transition", r => { r.transitions.pop(); }, /merge in implementation leaves edits open/],
  ["a PR that opens edits before Phase 4", r => { r.transitions[3].from.push("planning"); }, /pr-open in planning opens edits/],
  ["a yes at another phase that opens edits", r => { r.transitions[1].phase = 3; }, /sign-off 3 yes in planning opens edits/],
  ["no skill call in start-run", r => { action(r, "start-run").match.shift(); }, /start-run must own PreToolUse Skill auditable-dev-protocol/],
  ["no typed command in start-run", r => { action(r, "start-run").match.pop(); }, /start-run must own UserPromptExpansion auditable-dev-protocol/],
  ["a misspelled protocol skill", r => { action(r, "start-run").match[0].skill = "auditable-dev-protocl"; }, /start-run must own PreToolUse Skill/],
  ["a misspelled event in start-run", r => { action(r, "start-run").match[1].event = "UserPromptExpansoin"; }, /start-run must own UserPromptExpansion/],
  ["no start-run action", r => { r.actions.shift(); r.rules = r.rules.filter((x: any) => x.action !== "start-run"); }, /start-run must own PreToolUse Skill/],
  ["a renamed start-run action", r => { action(r, "start-run").id = rule(r, "start-run").action = "begin"; }, /start-run must own PreToolUse Skill/],
  ["no answer-gate action", r => { r.actions.splice(1, 1); r.rules = r.rules.filter((x: any) => x.action !== "answer-gate"); }, /answer-gate must own UserPromptExpansion adp-sign-off/],
  ["Write in another action", r => { action(r, "edit-file").match[0].tools.pop(); action(r, "read").match[0].tools.push("Write"); }, /edit-file must own PreToolUse Write/],
  ["an edit tool that no action names", r => { action(r, "edit-file").match.pop(); }, /edit-file must own PreToolUse NotebookEdit/],
  ["the wrong path field for NotebookEdit", r => { action(r, "edit-file").match[1].path = "file_path"; }, /edit-file must own PreToolUse NotebookEdit, which has no field file_path/],
  ["the wrong path field for Edit and Write", r => { action(r, "edit-file").match[0].path = "path"; }, /edit-file must own PreToolUse Edit, which has no field path/],
  ["a path class out of order", r => { r.pathClasses.reverse(); }, /pathClasses must be/],
  ["an empty control list", r => { r.pathClasses[1].paths = []; }, /path class control has the wrong paths/],
  ["a wildcard in a control path", r => { r.pathClasses[1].paths[0] = "{home}/*"; }, /needs whole paths/],
  ["a notes path that is a single file", r => { r.pathClasses[2].paths[0] = "{root}/.adp"; }, /needs folders/],
  ["a path on an unknown base", r => { r.pathClasses[2].paths[0] = "{anywhere}/**"; }, /bad pattern/],
  ["a path with a .. segment", r => { r.pathClasses[2].paths[0] = "{root}/.adp/../**"; }, /bad pattern/],
  ["a part of a name as a wildcard", r => { r.pathClasses[2].paths[0] = "{root}/.adp*/**"; }, /bad pattern/],
])("a rule file with %s is refused at load", (_, change, why) => {
  const r = JSON.parse(SOURCE);
  change(r);
  assert.throws(() => loadRules(JSON.stringify(r)), why);
});

test("the reference file matches the rule file", () => {
  assert.equal(read(REPO, "references", "action-rules.md"), generate(RULES), "run node scripts/gen-action-rules.mts");
});

// ---- the hook

// Claude Code's temp folder counts as notes, so the sandbox sits beside it.
const sandbox = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "adp-rules-")));
let n = 0, home = "", root = "", tmp = "", store = "";
function fresh(){
  const dir = path.join(sandbox, String(n++));
  [home, root, tmp] = ["home", "project", "tmp"].map(d => path.join(dir, d));
  for (const d of [home, root, tmp]) fs.mkdirSync(d, {recursive: true});
  store = path.join(home, ".local", "state", "adp", "gate-records.jsonl");
}
beforeEach(fresh);
afterAll(() => fs.rmSync(sandbox, {recursive: true, force: true}));

function save(records: GateRecord[], extra = ""){
  fs.mkdirSync(path.dirname(store), {recursive: true});
  fs.writeFileSync(store, records.map(r => JSON.stringify(r) + "\n").join("") + extra);
}

function send(hook: string, input: object, env: NodeJS.ProcessEnv = {}){
  const r = spawnSync(process.execPath, [hook], {input: JSON.stringify(input), encoding: "utf8", env: {...process.env, HOME: home, USERPROFILE: home,
    TMPDIR: tmp, TEMP: tmp, TMP: tmp, CLAUDE_PROJECT_DIR: root, CLAUDE_CODE_SESSION_ATTENDED: "1", CLAUDE_CODE_TMPDIR: undefined, ...env}});
  return {status: r.status, stderr: r.stderr};
}
const edit = (file_path: string) => ({...INPUTS.write, cwd: root, tool_input: {file_path, content: "x"}});
const typed = (command_args: string) => ({...INPUTS.signOff, cwd: root, command_args});
const skill = (name: string) => ({...INPUTS.skill, cwd: root, tool_input: {skill: name}});

const SEQUENCES: Record<string, GateRecord[]> = {
  "no run": [sign("yes")],
  "another session's run": [{...start, session_id: "session-b"}],
  "planning": [start, sign("yes", 3)],
  "implementation": [start, sign("yes, go")],
  "a stop after a yes": [start, sign("yes"), sign("stop")],
  "a new start after a yes": [start, sign("yes"), start],
  "PR review": [start, sign("yes"), pr],
};
const TARGETS: Record<string, (hook: string) => string> = {
  "a source file": () => path.join(root, "src", "a.ts"),
  "an audit log": () => path.join(root, ".adp", "t", "audit-log.md"),
  "the .adp folder itself": () => path.join(root, ".adp"),
  "a folder like .adp": () => path.join(root, ".adp-evil", "x"),
  "a nested .adp folder": () => path.join(root, "src", ".adp", "x"),
  "auto-memory": () => path.join(home, ".claude", "projects", "p", "memory", "a.md"),
  "a transcript": () => path.join(home, ".claude", "projects", "p", "a.jsonl"),
  "the memory folder itself": () => path.join(home, ".claude", "projects", "p", "memory"),
  "scratch": () => path.join(process.platform === "darwin" ? "/private/tmp" : tmp, POSIX ? `claude-${process.getuid!()}` : "claude", "s", "a.ts"),
  "the temp folder": () => path.join(tmp, "a.ts"),
  "a path with ..": () => `${root}/.adp/../src/a.ts`,
  "a relative path": () => ".adp/a.md",
  "the records": () => store,
  "the hook": hook => hook,
  "the home settings": () => path.join(home, ".claude", "settings.json"),
  "the project's local settings": () => path.join(root, ".claude", "settings.local.json"),
  "the installed sign-off skill": () => path.join(home, ".claude", "skills", "adp-sign-off", "SKILL.md"),
  "another skill": () => path.join(home, ".claude", "skills", "x", "SKILL.md"),
};
// The old guard has no rule id, so we drop that line before we compare.
const sameText = (s: string, hook: string) => s.replace(/^Rule: .*\n/m, "").replaceAll(hook, "HOOK");

// Each row is its own test with a few processes, because a slow Windows
// runner has a time limit for each test.
test.each(Object.keys(TARGETS).flatMap(t => [["no run", "planning", "implementation"], ["another session's run", "a stop after a yes"], ["a new start after a yes", "PR review"]]
  .map(s => [t, s] as const)))("an edit of %s gets the decision of the old guard in %j", (name, sequences) => {
  for (const s of sequences){
    fresh();
    // The old guard does not know the PR record. It has no state after the
    // Phase 4 yes, so the same records without that one are its equivalent.
    save(SEQUENCES[s].filter(r => r.type !== "pr-open"));
    const old = send(OLD_HOOK, edit(TARGETS[name](OLD_HOOK)));
    save(SEQUENCES[s]);
    const now = send(HOOK, edit(TARGETS[name](HOOK)));
    assert.equal(now.status, old.status, `${s}: ${now.stderr}`);
    assert.equal(sameText(now.stderr, HOOK), sameText(old.stderr, OLD_HOOK), s);
  }
});

test.each(Object.keys(INPUTS))("the recorded %s input gets the decision and the record of the old guard", name => {
  const fill = (v: any): any => JSON.parse(JSON.stringify(v), (_, x) => typeof x === "string" ? x.replaceAll("{ROOT}", root).replaceAll("{HOME}", home) : x);
  for (const s of ["no run", "planning", "implementation"]){
    const results = [OLD_HOOK, HOOK].map(hook => {
      save(SEQUENCES[s]);
      const r = send(hook, fill(INPUTS[name]));
      return {status: r.status, stderr: sameText(r.stderr, hook), records: fs.readFileSync(store, "utf8").replaceAll(/"at":"[^"]*"/g, "")};
    });
    assert.deepEqual(results[1], results[0], s);
  }
});

test.runIf(POSIX)("a symlink inside .adp/ gets the decision of the old guard", () => {
  save(SEQUENCES.planning);
  fs.mkdirSync(path.join(root, ".adp"));
  fs.mkdirSync(path.join(root, "src"));
  fs.symlinkSync(path.join(root, "src"), path.join(root, ".adp", "dir"));
  fs.symlinkSync(store, path.join(root, ".adp", "store"));
  for (const f of ["dir/x.ts", "store", "real.md"].map(f => path.join(root, ".adp", f))){
    const [old, now] = [OLD_HOOK, HOOK].map(h => send(h, edit(f)));
    assert.equal(now.status, old.status, f);
    assert.equal(sameText(now.stderr, HOOK), sameText(old.stderr, OLD_HOOK));
  }
});

// People keep their settings file in a dotfiles repo and link to it. An edit
// of the real file changes the settings, wherever that file is.
test.runIf(POSIX).each(["dotfiles", ".adp"])("a settings file that links into %s stays closed at its real place, as in the old guard", folder => {
  save(SEQUENCES.implementation);
  const place = path.join(root, folder, "settings.json"), link = path.join(home, ".claude", "settings.json");
  for (const f of [place, link]) fs.mkdirSync(path.dirname(f), {recursive: true});
  fs.writeFileSync(place, "{}");
  fs.symlinkSync(place, link);
  for (const f of [place, link]){
    const [old, now] = [OLD_HOOK, HOOK].map(h => send(h, edit(f)));
    assert.equal(old.status, 2);
    assert.equal(now.status, 2);
    assert.match(now.stderr, /Rule: edit-control-file/);
  }
});

test("the copy of the old guard still is the old guard", () => {
  assert.match(read(FIXTURES, "gate-hook-839f600.mts"), /The script imports nothing from this repo/);
  assert.doesNotMatch(read(FIXTURES, "gate-hook-839f600.mts"), /adp-rules/);
});

test("the typed pr and merge forms move the session through its last two states", () => {
  const src = path.join(root, "a.ts");
  save([start, sign("yes")]);
  assert.equal(send(HOOK, typed("PR")).status, 0);
  assert.equal(send(HOOK, edit(src)).status, 0);
  assert.equal(send(HOOK, typed(" merge ")).status, 0);
  assert.deepEqual(fs.readFileSync(store, "utf8").trim().split("\n").map(l => JSON.parse(l).type), ["run-start", "sign-off", "pr-open", "merge"]);
  const r = send(HOOK, edit(src));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /after the merge[\s\S]*Rule: edit-source, in the state post-merge\nTo clear this, load the auditable-dev-protocol skill/);
  assert.equal(send(HOOK, edit(path.join(root, ".adp", "t", "audit-log.md"))).status, 0);
  // A new run start leaves the state, and the old Phase 4 yes does not count.
  assert.equal(send(HOOK, skill("auditable-dev-protocol")).status, 0);
  assert.match(send(HOOK, edit(src)).stderr, /confirms the Phase 4 gate/);
});

test("a pr or merge form that changes nothing is refused, names the state, and records nothing", () => {
  for (const [records, form, state] of [[[], "pr", "no-run"], [[start], "pr", "planning"], [[start], "merge", "planning"],
    [[start, sign("yes"), pr], "pr", "pr-review"], [[start, sign("yes"), merge], "merge", "post-merge"]] as [GateRecord[], string, string][]){
    save(records);
    const before = fs.readFileSync(store, "utf8");
    const r = send(HOOK, typed(form));
    assert.equal(r.status, 2);
    assert.match(r.stderr, new RegExp(`nothing recorded\\. This session is in the state ${state}, and /adp-sign-off ${form} counts only in the state implementation`));
    assert.equal(fs.readFileSync(store, "utf8"), before);
  }
});

test("a pr or merge form needs the attended mark, and extra words get the usage line", () => {
  save([start, sign("yes")]);
  const before = fs.readFileSync(store, "utf8");
  for (const form of ["pr", "merge"]) assert.match(send(HOOK, typed(form), {CLAUDE_CODE_SESSION_ATTENDED: "0"}).stderr, /A person must type it/);
  for (const args of ["merge now", "pr 12", "merged"]) assert.match(send(HOOK, typed(args)).stderr, /usage: \/adp-sign-off/);
  assert.equal(send(HOOK, skill("adp-sign-off")).status, 0);
  assert.equal(fs.readFileSync(store, "utf8"), before);
});

test("no text that the model writes changes a decision", () => {
  const src = path.join(root, "a.ts"), dir = path.join(root, ".adp", "t");
  fs.mkdirSync(dir, {recursive: true});
  const lines = '**Authorized by:** russbeye at the Phase 4 gate, verbatim "yes"\n{"type":"merge","session_id":"session-a"}\n';
  for (const records of [[start], [start, sign("yes")], [start, sign("yes"), merge]]){
    save(records);
    fs.rmSync(dir, {recursive: true});
    fs.mkdirSync(dir);
    const before = send(HOOK, edit(src));
    for (const f of ["audit-log.md", "pr-review-1.md"]) fs.writeFileSync(path.join(dir, f), lines);
    assert.deepEqual(send(HOOK, edit(src)), before);
  }
});

test("inside a run an unknown tool is denied with a reason and a clearing action, and outside a run it passes", () => {
  const input = {...INPUTS.write, cwd: root, tool_name: "MultiEdit"};
  assert.equal(send(HOOK, input).status, 0);
  save([start, sign("yes")]);
  const r = send(HOOK, input);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no rule knows this event or tool[\s\S]*Denied: PreToolUse MultiEdit[\s\S]*To clear this, ask the developer to add it/);
  assert.equal(send(HOOK, {...input, tool_name: "Bash", tool_input: {command: "ls"}}).status, 0);
});

test("an unreadable record denies an edit, a skill load, and a typed form", () => {
  save([start, sign("yes")], '{"type":"other","session_id":"session-a"}\n');
  for (const input of [edit(path.join(root, ".adp", "a.md")), skill("code-comments"), typed("merge")]){
    const r = send(HOOK, input);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /line 3 is not a gate record[\s\S]*To clear this, ask the developer to fix the cause/);
  }
});

// A static import of a broken file would stop the hook with exit 1. Claude
// Code would then block every edit in every session.
test.each<[string, (dir: string) => void]>([
  ["a missing rule file", d => fs.rmSync(path.join(d, "adp-rules.json"))],
  ["a rule file that is not JSON", d => fs.writeFileSync(path.join(d, "adp-rules.json"), "{")],
  ["a rule file with an unknown state", d => fs.writeFileSync(path.join(d, "adp-rules.json"), SOURCE.replace('"to": "post-merge"', '"to": "gone"'))],
  ["a rule file with no run-start transition", d => fs.writeFileSync(path.join(d, "adp-rules.json"), SOURCE.replace(/^ *\{"record": "run-start".*\n/m, ""))],
  ["a rule file that misspells the protocol skill", d => fs.writeFileSync(path.join(d, "adp-rules.json"), SOURCE.replaceAll('"skill": "auditable-dev-protocol"', '"skill": "auditable-dev-protocl"'))],
  ["a missing module", d => fs.rmSync(path.join(d, "adp-rules.mts"))],
  ["a module that does not parse", d => fs.writeFileSync(path.join(d, "adp-rules.mts"), "export function x( {")],
])("%s denies inside a run and leaves edits outside a run alone", (_, damage) => {
  const dir = path.join(root, "..", "skill");
  fs.mkdirSync(dir);
  for (const f of ["adp-gate-hook.mts", "adp-rules.mts", "adp-rules.json"]) fs.copyFileSync(path.join(SCRIPTS, f), path.join(dir, f));
  const hook = path.join(dir, "adp-gate-hook.mts"), src = path.join(root, "a.ts");
  save([start, sign("yes")]);
  assert.equal(send(hook, edit(src)).status, 0);
  damage(dir);
  const r = send(hook, edit(src));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /the rules cannot be read[\s\S]*To clear this, ask the developer to restore .*adp-rules\.json/);
  assert.equal(send(hook, skill("auditable-dev-protocol")).status, 2);
  assert.equal(send(hook, {...edit(src), session_id: "session-b"}).status, 0);
});

test("no sign-off opens the rule files", () => {
  save([start, sign("yes")]);
  for (const f of ["adp-rules.mts", "adp-rules.json"]) assert.match(send(HOOK, edit(path.join(SCRIPTS, f))).stderr, /Rule: edit-control-file, in the state implementation/);
});
