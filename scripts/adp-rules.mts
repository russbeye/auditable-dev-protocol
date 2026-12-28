/* The rule check mechanism of the ADP harness.

   adp-rules.json holds the rules, and this module reads them. It names the
   action of a hook input, replays gate records into a run state, and looks up
   the one rule that decides. Every function here is pure. It gets its facts
   from the caller and reads no disk, no environment, and no clock. */

type PathClass = "malformed" | "control" | "notes" | "source";
// A target takes the first class that fits, so no target has two classes.
const PATH_CLASSES: PathClass[] = ["malformed", "control", "notes", "source"];

type Match = {event: string; tools?: string[]; skill?: string; path?: string};
type Action = {id: string; means: string; match: Match[]};
type State = {id: string; means: string};
type Transition = {record: string; phase?: number; answer?: "yes" | "other"; from: string[]; to: string};
type Denial = {states: string[]; reason: string; clear: string};
type Rule = {id: string; action: string; path?: PathClass; allow: string[]; deny: Denial[]};
type Rules = {
  pathClasses: {id: PathClass; means: string; paths: string[]}[];
  states: State[];
  transitions: Transition[];
  actions: Action[];
  rules: Rule[];
};

type GateRecord =
  | {type: "run-start" | "pr-open" | "merge"; session_id: string; at: string}
  | {type: "sign-off"; session_id: string; at: string; phase: number; answer: string};

type Decision = {allow: true; rule: string} | {allow: false; rule: string; reason: string; clear: string};

const NO_RUN = "no-run";
const UNKNOWN = "unknown";
const ANY_MCP = "mcp__*";

function text(v: unknown, name: string): string {
  if (typeof v !== "string" || !v) throw new Error(`the hook input has no ${name}`);
  return v;
}

function check(ok: unknown, why: string): asserts ok {
  if (!ok) throw new Error(why);
}

// We refuse a field that we do not know. A misspelled field would otherwise
// drop a condition from a rule, and nobody would see it.
function fields(v: any, where: string, required: string[], optional: string[] = []){
  check(v && typeof v === "object" && !Array.isArray(v), `${where} is not an object`);
  for (const k of required) check(k in v, `${where} has no ${k}`);
  for (const k of Object.keys(v)) check(required.includes(k) || optional.includes(k), `${where} has an unknown field ${k}`);
}

function word(v: unknown, where: string){
  check(typeof v === "string" && v.trim(), `${where} is not a text`);
}

function list(v: unknown, where: string){
  check(Array.isArray(v), `${where} is not a list`);
}

function words(v: any, where: string, known?: string[]){
  list(v, where);
  for (const x of v){
    word(x, `an entry of ${where}`);
    check(!known || known.includes(x), `${where} names an unknown value ${x}`);
  }
  check(new Set(v).size === v.length, `${where} names a value twice`);
}

function once(keys: string[], where: string){
  keys.forEach((k, i) => check(keys.indexOf(k) === i, `${where} holds ${k} twice`));
}

const matchKey = (event: string, tool = "", skill = "") => [event, tool, skill].join(" ");
const matchKeys = (m: Match) => (m.tools ?? [""]).map(t => matchKey(m.event, t, m.skill));
const ruleKey = (action: string, path?: string) => path ? `${action} on ${path}` : action;

// A base, then plain names or one-segment wildcards, then an optional "/**"
// for everything below. A pattern has no other form, so it stays easy to read.
const PATTERN = /^\{(root|home|scratch|projects|records|scripts)\}(\/(\*|[\w.-]+))*(\/\*\*)?$/;

/* A record with no transition leaves the state as it was. A forgotten
   transition could therefore leave edits open, and nobody would see it. So we
   try every record in every state. Only a Phase 4 yes may open edits. A run
   start, any other Phase 4 answer, and a merge must each close them. */
function checkLock(r: Rules){
  const at = "", session_id = "";
  const signs = [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap(phase => ["yes", "other"].map(answer => ({type: "sign-off" as const, session_id, at, phase, answer})));
  const plain = (["run-start", "pr-open", "merge"] as const).map(type => ({type, session_id, at}));
  const open = (state: string) => state !== NO_RUN && decide(r, "edit-file", "source", state).allow;
  for (const {id} of r.states) for (const record of [...plain, ...signs]){
    const name = record.type === "sign-off" ? `sign-off ${record.phase} ${record.answer}` : record.type;
    const to = nextState(r, id, record);
    check(name !== "run-start" || to !== NO_RUN, `a run start in ${id} leaves the session in ${NO_RUN}`);
    check(!open(to) || !["run-start", "sign-off 4 other", "merge"].includes(name), `${name} in ${id} leaves edits open`);
    check(!open(to) || open(id) || name === "sign-off 4 yes", `${name} in ${id} opens edits`);
  }
}

/* The hook records a run and a sign-off by the name of their actions, and the
   lock acts on edit-file. An input that lost its action would fall to a wider
   one that always allows. So we classify each input that the lock needs. */
function checkInputs(r: Rules){
  const needs: [string, string, string, object][] = [
    ["start-run", "PreToolUse", "Skill", {skill: "auditable-dev-protocol"}],
    ["start-run", "UserPromptExpansion", "auditable-dev-protocol", {}],
    ["answer-gate", "UserPromptExpansion", "adp-sign-off", {}],
    ["edit-file", "PreToolUse", "Edit", {file_path: "/x"}],
    ["edit-file", "PreToolUse", "Write", {file_path: "/x"}],
    ["edit-file", "PreToolUse", "NotebookEdit", {notebook_path: "/x"}],
  ];
  for (const [action, hook_event_name, name, tool_input] of needs){
    const what = [hook_event_name, name, (tool_input as any).skill].filter(Boolean).join(" ");
    // We check the path field first. classify would report a wrong one as a
    // fault of the hook input, and the fault is in the rule file.
    const field = r.actions.flatMap(a => a.match).find(m => m.path && m.tools?.includes(name))?.path;
    check(!field || field in tool_input, `${action} must own ${what}, which has no field ${field}`);
    const got = classify(r, {hook_event_name, tool_name: name, command_name: name, tool_input}).action;
    check(got === action, `${action} must own ${what}, which goes to ${got}`);
  }
}

/* Reads the rule file and refuses one that is not complete. Each action and
   path class must have exactly one rule, and each rule must name every state
   once. So no decision depends on the order of the file, and no case falls
   through to a default. The inputs that the lock needs must keep their
   actions, and the transitions must keep the lock on edits. */
function loadRules(source: string): Rules {
  const r = JSON.parse(source);
  const parts = ["pathClasses", "states", "transitions", "actions", "rules"];
  fields(r, "the rule file", parts);
  for (const k of parts) list(r[k], k);

  r.pathClasses.forEach((c: any, i: number) => {
    fields(c, `path class ${i + 1}`, ["id", "means", "paths"]);
    word(c.means, `the meaning of path class ${c.id}`);
    words(c.paths, `path class ${c.id}`);
    for (const p of c.paths){
      check(PATTERN.test(p) && !/\/\.\.?(\/|$)/.test(p), `path class ${c.id} has a bad pattern ${p}`);
      if (c.id === "control") check(!p.includes("*"), `path class control needs whole paths, not ${p}`);
      if (c.id === "notes") check(p.endsWith("/**"), `path class notes needs folders, not ${p}`);
    }
    check(["control", "notes"].includes(c.id) === c.paths.length > 0, `path class ${c.id} has the wrong paths`);
  });
  check(r.pathClasses.map((c: any) => c.id).join() === PATH_CLASSES.join(), `pathClasses must be ${PATH_CLASSES.join(", ")}`);

  r.states.forEach((s: any, i: number) => {
    fields(s, `state ${i + 1}`, ["id", "means"]);
    word(s.id, `the id of state ${i + 1}`);
    word(s.means, `the meaning of state ${s.id}`);
  });
  const states: string[] = r.states.map((s: any) => s.id);
  once(states, "states");
  check(states.includes(NO_RUN), `states has no ${NO_RUN}`);

  const steps: string[] = [];
  r.transitions.forEach((t: any, i: number) => {
    const where = `transition ${i + 1}`;
    fields(t, where, ["record", "from", "to"], ["phase", "answer"]);
    check(["run-start", "sign-off", "pr-open", "merge"].includes(t.record), `${where} names an unknown record ${t.record}`);
    if (t.record === "sign-off"){
      check(Number.isInteger(t.phase) && t.phase >= 1 && t.phase <= 9, `${where} needs a phase from 1 to 9`);
      check(t.answer === "yes" || t.answer === "other", `${where} needs the answer yes or other`);
    } else check(!("phase" in t) && !("answer" in t), `${where} has a phase or an answer that its record does not hold`);
    words(t.from, `the source of ${where}`, states);
    words([t.to], `the target of ${where}`, states);
    check(t.to !== NO_RUN, `${where} leads back to ${NO_RUN}`);
    for (const s of t.from) steps.push([t.record, t.phase, t.answer, "from", s].filter(Boolean).join(" "));
  });
  once(steps, "transitions");

  r.actions.forEach((a: any, i: number) => {
    fields(a, `action ${i + 1}`, ["id", "means", "match"]);
    word(a.id, `the id of action ${i + 1}`);
    word(a.means, `the meaning of action ${a.id}`);
    list(a.match, `the match of action ${a.id}`);
    check((a.id === UNKNOWN) === (a.match.length === 0), `action ${a.id} has the wrong match`);
    for (const m of a.match){
      fields(m, `a match of action ${a.id}`, ["event"], ["tools", "skill", "path"]);
      for (const k of ["event", "skill", "path"]) if (k in m) word(m[k], `the ${k} of action ${a.id}`);
      check((m.event === "PreToolUse") === ("tools" in m), `action ${a.id} must name tools for PreToolUse and for no other event`);
      if (m.tools) words(m.tools, `the tools of action ${a.id}`);
      check(!("path" in m) || m.tools, `action ${a.id} has a path without a tool`);
    }
    const paths = a.match.filter((m: any) => "path" in m).length;
    check(paths === 0 || paths === a.match.length, `action ${a.id} names a path in only some of its matches`);
  });
  const actions: Action[] = r.actions;
  once(actions.map(a => a.id), "actions");
  check(actions.some(a => a.id === UNKNOWN), `actions has no ${UNKNOWN}`);
  once(actions.flatMap(a => a.match.flatMap(matchKeys)), "the matches");

  r.rules.forEach((x: any, i: number) => {
    fields(x, `rule ${i + 1}`, ["id", "action", "allow", "deny"], ["path"]);
    word(x.id, `the id of rule ${i + 1}`);
    words([x.action], `the action of rule ${x.id}`, actions.map(a => a.id));
    if ("path" in x) words([x.path], `the path of rule ${x.id}`, PATH_CLASSES);
    words(x.allow, `the allow list of rule ${x.id}`, states);
    list(x.deny, `the deny list of rule ${x.id}`);
    for (const d of x.deny){
      fields(d, `a denial of rule ${x.id}`, ["states", "reason", "clear"]);
      words(d.states, `a denial of rule ${x.id}`, states);
      word(d.reason, `the reason of rule ${x.id}`);
      word(d.clear, `the clearing action of rule ${x.id}`);
    }
    const named = [...x.allow, ...x.deny.flatMap((d: any) => d.states)];
    once(named, `rule ${x.id}`);
    for (const s of states) check(named.includes(s), `rule ${x.id} does not say what happens in ${s}`);
    // The hook lets an edit pass without this file when no run is on record.
    check(x.allow.includes(NO_RUN), `rule ${x.id} denies in ${NO_RUN}, and the harness acts only inside a run`);
  });
  once(r.rules.map((x: any) => x.id), "rule ids");
  const have: string[] = r.rules.map((x: any) => ruleKey(x.action, x.path));
  once(have, "rules");
  const need = actions.flatMap(a => a.match.some(m => m.path) ? PATH_CLASSES.map(c => ruleKey(a.id, c)) : [ruleKey(a.id)]);
  for (const k of need) check(have.includes(k), `no rule covers ${k}`);
  for (const k of have) check(need.includes(k), `a rule covers ${k}, which cannot happen`);
  checkInputs(r);
  checkLock(r);
  return r;
}

// A plugin install names a skill with the plugin's prefix, and a typed
// command can carry a slash.
const bareSkill = (name: string) => name.replace(/^\//, "").replace(/^.+:/, "");

/* Names the action of one hook input. An edit also gives its target path. A
   match that names a skill wins over one that does not, because it says more
   about the same input. */
function classify(rules: Rules, input: any): {action: string; target?: string} {
  const event = text(input?.hook_event_name, "hook_event_name");
  let tool = "", skill = "";
  if (event === "PreToolUse"){
    tool = text(input.tool_name, "tool_name");
    if (tool.startsWith("mcp__")) tool = ANY_MCP;
    if (tool === "Skill") skill = bareSkill(text(input.tool_input?.skill, "skill name"));
  } else if (event === "UserPromptExpansion") skill = bareSkill(text(input.command_name, "command_name"));

  for (const key of new Set([matchKey(event, tool, skill), matchKey(event, tool)])){
    for (const a of rules.actions){
      const m = a.match.find(m => matchKeys(m).includes(key));
      if (m) return {action: a.id, ...(m.path && {target: text(input.tool_input?.[m.path], "target path")})};
    }
  }
  return {action: UNKNOWN};
}

// We do not judge what an answer means. The developer opens the guard with
// the word yes at the start, and any other answer keeps it closed.
const opens = (answer: string) => /^yes(?=[\s,.!;:]|$)/i.test(answer);

// The state after one more record. A record with no transition from the
// current state changes nothing.
function nextState(rules: Rules, state: string, r: GateRecord): string {
  const t = rules.transitions.find(t => t.record === r.type && t.from.includes(state)
    && (r.type !== "sign-off" || (t.phase === r.phase && t.answer === (opens(r.answer) ? "yes" : "other"))));
  return t ? t.to : state;
}

// The caller passes the records of one session, oldest first.
const stateOf = (rules: Rules, records: GateRecord[]) => records.reduce((s, r) => nextState(rules, s, r), NO_RUN);

function decide(rules: Rules, action: string, path: PathClass | undefined, state: string): Decision {
  const rule = rules.rules.find(r => r.action === action && r.path === path);
  if (!rule) throw new Error(`no rule covers ${ruleKey(action, path)}`);
  if (rule.allow.includes(state)) return {allow: true, rule: rule.id};
  const d = rule.deny.find(d => d.states.includes(state));
  if (!d) throw new Error(`rule ${rule.id} does not know the state ${state}`);
  return {allow: false, rule: rule.id, reason: d.reason, clear: d.clear};
}

export {classify, decide, loadRules, nextState, NO_RUN, PATH_CLASSES, stateOf, UNKNOWN};
export type {Decision, GateRecord, PathClass, Rules};
