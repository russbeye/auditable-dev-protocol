/* Checks on the repo as a whole. The skill runs on Node alone, so no
   tracked file may call Python or need it, and SKILL.md must name only the
   commands that exist. The scan skips .adp, because audit logs record the
   history of files that the repo no longer holds. */
import {test} from "vitest";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..", "..");
// We build the words from parts and keep them out of the test names, so this
// file does not trip its own scan once git tracks it.
const PY = "python";
// A call is the lowercase command with a flag or a script after it. Prose
// such as "Python 3.7" stays legal, because census advice in the references
// names the language without running it. A shebang counts as a call, so a
// script with no .py extension cannot slip past the file check.
const CALL = new RegExp(`\\b${PY}3?\\s+(-|\\S+\\.py\\b)|\\bpip3?\\s+install\\b|^#!.*\\b${PY}`);
const NEEDS = new RegExp(`\\bpy${"yaml"}\\b`, "i");

function tracked(): string[] {
  const res = spawnSync("git", ["ls-files", "-z"], {cwd: ROOT, encoding: "utf8"});
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.split("\0").filter(f => f && !f.startsWith(".adp/"));
}

test("the repo tracks no Python file", () => {
  assert.deepEqual(tracked().filter(f => f.endsWith(".py")), []);
});

test("no tracked file calls Python, installs a Python package, or names its YAML library", () => {
  const hits: string[] = [];
  for (const f of tracked()){
    const text = fs.readFileSync(path.join(ROOT, f), "utf8");
    text.split("\n").forEach((line, i) => { if (CALL.test(line) || NEEDS.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`); });
  }
  assert.deepEqual(hits, []);
});

test("SKILL.md launches mission control and validates through the Node scripts", () => {
  const skill = fs.readFileSync(path.join(ROOT, "SKILL.md"), "utf8");
  assert.ok(skill.includes("node <skill-dir>/scripts/adp-launch.mts"), "launcher command");
  assert.ok(skill.includes("node <skill-dir>/scripts/validate-prompt.mts <file>"), "validator command");
  for (const retired of ["adp-serve.py", "validate-prompt.py", ...RETIRED_PAGES]) assert.ok(!skill.includes(retired), retired);
});

// The harness loads only SKILL.md, so a phase file that SKILL.md does not name
// never reaches the model, and a name with no file behind it sends the model
// to a failed Read.
test("SKILL.md names a phase file and an artifact file for every phase, and every file it names exists", () => {
  const skill = fs.readFileSync(path.join(ROOT, "SKILL.md"), "utf8");
  const named = new Set([...skill.matchAll(/<skill-dir>\/(references\/(?:(?:phases|artifacts)\/[\w-]+|sections)\.md)/g)].map(m => m[1]));
  for (const rel of named) assert.ok(fs.existsSync(path.join(ROOT, rel)), rel);
  for (const dir of ["phases", "artifacts"]){
    for (const f of fs.readdirSync(path.join(ROOT, "references", dir))) assert.ok(named.has(`references/${dir}/${f}`), `${dir}/${f} is not named`);
  }
  assert.ok(named.has("references/sections.md"), "references/sections.md is not named");
  for (let n = 1; n <= 9; n++){
    const row = skill.split("\n").find(l => l.startsWith(`| ${n} | `));
    assert.ok(row?.includes(`/references/phases/phase-${n}-`) && row.includes("/references/artifacts/"), `phase ${n} has no loading row`);
  }
});

// A run logs an assumption the moment it makes one, so its first Decision Log
// entry can come at Phase 2 or 3. The Phase 5 loading row is then too late,
// and a rule that names only some phases leaves the others without the template.
test("SKILL.md tells a run to read the Decision Log template before its first entry at any phase", () => {
  const skill = fs.readFileSync(path.join(ROOT, "SKILL.md"), "utf8");
  const rule = skill.split(/\n(?=- )|\n\n/).find(p => p.includes("references/artifacts/decision-log.md") && p.includes("first Decision Log entry"));
  assert.ok(rule, "no rule sends a run to the template before its first entry");
  assert.match(rule, /at any phase/);
  assert.doesNotMatch(skill, /Phases \d to \d, read/, "a phase range still limits the read");
});

// Decisions start at Phase 3, so the Decision Log can open above the
// Pre-Mortem Report. The template file owns where an entry goes, because a
// run reads that file before its first entry. A text that still ties the
// Decision Log to Phase 5, or a Phase 2 text that still logs an accepted
// unknown, would send a run back to the old rule.
test("the Decision Log template says where an entry goes, and no protocol text ties the Decision Log to Phase 5 or to Phase 2", () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\s+/g, " ");
  const template = read("references/artifacts/decision-log.md");
  assert.match(template, /Write each entry under the last ## Decision Log heading in the log when no other section follows that heading\./);
  assert.match(template, /Otherwise open a new ## Decision Log heading at the end of the log/);
  assert.match(template, /The parser ends an entry's fields at a blockquote, a code fence, or a gate slot line\./);
  assert.doesNotMatch(read("SKILL.md"), /opens in Phase 5/);
  for (const f of ["references/phases/phase-2-literature-review.md", "references/artifacts/knowledge-gap.md"])
    assert.doesNotMatch(read(f), /accepted unknown|logged to Decision Log/i, f);
  assert.match(read("references/phases/phase-3-hypothesis.md"), /Log each unanswered Open Question that the recommendation rests on/);
});

// A ready PR that opens at Phase 7 carries no rollback triggers and no
// watches, and a run that wants them there reads the Phase 8 files early. So
// one file owns the PR rule, and a run reads it at the action. The Phase 7
// gate offers only a draft, and the Phase 9 gate builds the body. A body
// list that drops the Deployment Risk Statement or the ticket list would
// bring the short body back.
test("one file owns the PR rule, the Phase 7 gate offers only a draft, and the Phase 9 gate builds the full body", () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\s+/g, " ");
  const rule = read("references/pull-request.md");
  assert.match(rule, /Read it before you open a PR, mark one ready, or edit its body, at any phase\./);
  assert.match(rule, /At the Phase 7 gate, ask the developer whether to open the PR now as a draft\./);
  assert.match(rule, /Never open a ready PR at Phase 7\./);
  assert.match(rule, /No review round runs on a draft\./);
  const body = rule.match(/A ready PR holds these sections, in this order: (.*?) Take each section/)?.[1] ?? "";
  for (const s of ["PR Summary", "Deployment Risk Statement", "Obligation Ticket List"]) assert.ok(body.includes(s), s);
  assert.match(rule, /rebuild the whole body from the latest sections, and ask the developer before you run `gh pr edit`/);
  assert.match(rule, /End every body with one line that names the audit log path, because a reviewer may not have the log\. Only an attribution line that the environment requires may follow that line\./);
  const skill = read("SKILL.md");
  assert.match(skill, /Before you open a PR, mark one ready, or edit its body, read `<skill-dir>\/references\/pull-request\.md`\./);
  const p7 = read("references/phases/phase-7-synthesis.md");
  assert.match(p7, /open the PR now as a draft, as `<skill-dir>\/references\/pull-request\.md` says/);
  assert.doesNotMatch(p7, /after Phase 9/);
  assert.match(read("references/phases/phase-9-obligations.md"), /Then build the PR body, and ask the developer whether to open the PR ready for review or to mark the draft ready/);
  const sections = read("references/sections.md");
  assert.doesNotMatch(sections, /Every run on record writes all nine phases before its PR opens/);
  assert.match(sections, /24 opened it after their ticket list, and 2 opened it before Phase 8/);
  assert.match(rule, /every PR review round lands after the chain\. A PR review round is a section whose heading names `PR #N`\./);
  assert.doesNotMatch(rule, /every review section/);
  // A light run has no Test Adversary Document, so SKILL.md's rule against a
  // PR without one must name the exception that the PR rule relies on.
  assert.match(rule, /A light run is the lighter version that SKILL\.md offers for a trivial task/);
  assert.match(skill, /\| No PR without a Test Adversary Document \| Analysis completes before synthesis\. A light run, the lighter version that the developer chose for a trivial task, is the one exception\. \|/);
});

// A gate holds the run until the developer answers, and the gate slot records
// that answer. A run that writes the slot before the answer has to invent a
// value, and PENDING there says the gate never passed. Runs copied a slot line
// out of a template before the gate and filled it with a placeholder. So no
// template shows a slot, and one file owns every slot's form and position.
// The scope of append-only history names each write that the protocol allows
// in place, so no run reads the slot as a correction.
test("each phase gate has one slot that holds only the developer's verbatim answer, and append-only history names its in-place writes", () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\s+/g, " ");
  const rule = read("references/gate-slots.md");
  assert.match(rule, /Read it when the developer answers a gate, before you write anything, at any phase\./);
  assert.match(rule, /Write a gate slot only when the developer's answer passes the gate\./);
  assert.match(rule, /Never write a placeholder in a slot\. PENDING, a dash, an empty value, and the template's bracket text are placeholders\./);
  assert.match(rule, /A gate slot is a new record at the end of its phase, so append-only history allows it/);
  assert.doesNotMatch(rule, /exception to append-only/);
  assert.match(read("SKILL.md"), /When the developer answers a gate, read `<skill-dir>\/references\/gate-slots\.md` before you write anything\./);
  const slot = (label: string, n: number) => `\`**${label}:** [developer] at the Phase ${n} gate, verbatim "[answer]" **Date:** [date]\``;
  const rows = [
    `| 1 | The Problem Statement | ${slot("Confirmed by", 1)} |`,
    `| 2 | The Open Questions | ${slot("Responded by", 2)} |`,
    `| 3 | The Recommendation Brief and any Decision Log entry of Phase 3 | ${slot("Confirmed by", 3)} |`,
    `| 4 | The Implementation Authorization | ${slot("Authorized by", 4)} |`,
    `| 5 | The Decision Log | ${slot("Confirmed by", 5)} |`,
    `| 6 | The Test Adversary Document | ${slot("Confirmed by", 6)} |`,
    `| 7 | The PR Summary block, after Test Coverage Gaps | ${slot("Confirmed by", 7)} |`,
    `| 8 | The Deployment Risk Statement | ${slot("Confirmed by", 8)} |`,
    '| 9 | The Obligation Ticket List and its ledger lines | `**Decision Log status:** CLOSED **Closed by:** [developer] at the Phase 9 gate, verbatim "[answer]" **Date:** [date]` |',
  ];
  for (const row of rows) assert.ok(rule.includes(row), row);
  assert.ok(rule.includes(slot("Confirmed by", 9)), "the slot for a log kept open at Phase 9");
  // Every phase ends with its own slot, so a blockquote that the phase wrote
  // sits above the slot, and no slot sits under a later phase's heading. A
  // phase that ends with a Decision Log entry takes its slot right after that
  // entry, and the parser ends the entry's fields there.
  assert.match(rule, /Each phase gate has one slot, and every phase ends with its slot\. No phase holds another phase's slot\./);
  assert.match(rule, /Write the slot at the end of the log when the answer passes the gate\. Block material that the phase wrote after its artifact, such as a dated blockquote, comes before the slot\./);
  assert.match(rule, /When the phase ends with a Decision Log entry, the slot follows that entry's fields directly\./);
  assert.doesNotMatch(rule, /below the H2 heading of the next section|A review-response gate after a PR round has no slot/);
  assert.match(rule, /At the Phase 2 gate, no Open Questions line takes the answer\./);
  // The companion sections that end at a developer's answer take a slot, and
  // the ones with no gate take none.
  assert.match(rule, /A section of kind `amendment`, `review`, or `ledger`, as `references\/sections\.md` defines them, ends with a slot when the developer's answer settles it\./);
  assert.ok(rule.includes('`**Responded by:** [developer] at the review-response gate for PR #[N] round [k], verbatim "[answer]" **Date:** [date]`'));
  assert.match(rule, /A section of kind `status`, `evidence`, or `ad-hoc` has no gate, so it takes no slot\./);
  assert.match(read("references/phases/phase-2-literature-review.md"), /The Phase 2 gate slot quotes the answers/);
  assert.doesNotMatch(read("references/phases/phase-2-literature-review.md"), /Open Questions list carries each answer/);
  // A slot line or an answer arrow in a template is a line that a run copies
  // before the gate, and the old placement rule called a gate answer block
  // material.
  for (const f of fs.readdirSync(path.join(ROOT, "references", "artifacts")).map(f => `references/artifacts/${f}`)){
    assert.doesNotMatch(read(f), /\*\*(Confirmed|Authorized|Closed) by:|\[question\] →|Gate confirmations and any other block material/, f);
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, f), "utf8"), /^Authorized by:/m, f);
  }
  const scope = read("references/sections.md");
  assert.match(scope, /A written record never changes, and a correction is a new record\./);
  assert.match(scope, /When the anchor drifts to another line, the cell's line hint follows it\./);
  // Every slot is appended at the end of its phase, so the scope names it as
  // a new record and never as an in-place write.
  assert.match(scope, /The protocol allows three writes in place/);
  assert.match(scope, /A gate slot is a new record, written once at the end of its phase when the developer's answer passes the gate, so append-only history already allows it\. `references\/gate-slots\.md` owns it\./);
  assert.match(read("references/gate-slots.md"), /Write the slot once, as the last line of its phase\. Write nothing after the slot until the next phase starts\./);
  assert.match(read("references/gate-slots.md"), /The next phase starts at its artifact's H2 heading, so write that heading before any record of that phase\./);
  // An amended Problem Statement is a correction, so it is a new section and
  // never a fifth in-place write.
  assert.match(scope, /A Problem Statement amended after its gate is a new `## Problem Statement — amendment` section at the end of the log/);
  assert.match(read("references/phases/phase-1-observation.md"), /A later change is a new section, as `references\/sections\.md` says/);
  // The scope names each in-place write and its owner. The owner must still
  // allow that write, or the scope says something false about it.
  const owners: [string, RegExp][] = [
    ["references/artifacts/decision-log.md", /apart from its Status line and a dated status note/],
    ["references/artifacts/pre-mortem.md", /PENDING until the mitigation lands, then a verbatim anchor/],
    ["references/artifacts/pre-mortem.md", /Found elsewhere in the file: drifted — update the hint\./],
    ["references/artifacts/obligation-ticket-list.md", /To correct a mis-recorded line, fix that line in place\./],
  ];
  for (const [f, allows] of owners){
    assert.ok(scope.includes(`\`${f}\``), `the scope does not name ${f}`);
    assert.match(read(f), allows, f);
  }
  const readme = read("README.md");
  assert.doesNotMatch(readme, /Nothing is edited after the fact\./);
  assert.match(readme, /A gate answer fills its gate's slot once, as the last line of its phase\./);
});

// The model reads the front matter description before the skill loads and the
// "When to run it" section after, so the two must give one answer. When they
// disagreed, the description started runs that the body only offered. We
// compare the rule sentences word for word after folding line breaks.
test("the description and \"When to run it\" give the same trigger rule and the same exclusion list", () => {
  const skill = fs.readFileSync(path.join(ROOT, "SKILL.md"), "utf8");
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const description = flat(skill.match(/^description: >-\n([\s\S]*?)\n\w+:/m)?.[1] ?? "");
  const body = flat(skill.match(/^## When to run it\n([\s\S]*?)\n## /m)?.[1] ?? "");
  const rules = [
    /Run it when the (?:user|developer) asks for this protocol, or for its artifacts on a code change\./,
    /offer it in one sentence before any file edit, and never start it unasked\./,
    /When unsure whether an ask is excluded, offer\./,
  ];
  for (const rule of rules){
    assert.match(description, rule, "description");
    assert.match(body, rule, "When to run it");
  }
  const exclusions = (text: string) => text.match(/Stay silent on (.+?\))\.(?: |$)/)?.[1];
  assert.ok(exclusions(description), "the description has no exclusion list");
  assert.equal(exclusions(body), exclusions(description));
});

// Agent Skills refuses a description over 1,024 characters, and a client that
// cuts the text instead would drop the exclusion list at its end.
test("the description fits the 1,024-character limit for Agent Skills", () => {
  const skill = fs.readFileSync(path.join(ROOT, "SKILL.md"), "utf8");
  const description = (skill.match(/^description: >-\n([\s\S]*?)\n\w+:/m)?.[1] ?? "").replace(/\s+/g, " ").trim();
  assert.ok(description.length > 0, "no description");
  assert.ok(description.length <= 1024, `${description.length} characters`);
});

const SKILL_FILES = ["SKILL.md", "references/sections.md", "references/pull-request.md", "references/gate-slots.md",
  ...["phases", "artifacts"].flatMap(d => fs.readdirSync(path.join(ROOT, "references", d)).map(f => `references/${d}/${f}`))];

// Each line under references/ has one owner file. A second copy would drift
// from the first, and a copy in SKILL.md would load into every run. We check
// lines and not paragraphs, so a pasted part of a paragraph counts too. A line
// may repeat inside its own file, as the ticket table header does in the
// Phase 9 worked example, and bare fence markers repeat everywhere.
test("each phase rule and template sits in one file, and SKILL.md holds none of them", () => {
  const lines = Object.fromEntries(SKILL_FILES.map(f => [f, fs.readFileSync(path.join(ROOT, f), "utf8").split("\n")]));
  const total = new Map<string, number>();
  for (const f of SKILL_FILES) for (const l of lines[f]) total.set(l, (total.get(l) ?? 0) + 1);
  const copied: string[] = [];
  for (const f of SKILL_FILES.filter(f => f !== "SKILL.md")){
    for (const l of new Set(lines[f])){
      if (!l.trim() || /^```\w*$/.test(l)) continue;
      const own = lines[f].filter(x => x === l).length;
      if (total.get(l) !== own) copied.push(`${f}: ${l.slice(0, 60)}`);
    }
  }
  assert.deepEqual(copied, []);
});

// Every level, value token, field label, and artifact key has one spelling in
// the text a run copies from. Two spellings in the templates would put both
// into new logs. The frozen index contract keeps the old spellings, because it
// documents logs that already hold them. We build no pattern from parts here,
// since the scan reads the skill text and never this file.
const OLD_SPELLING = new RegExp([
  String.raw`\bMEDIUM\b`, String.raw`\bMedium (and|or) low\b`, String.raw`\bH\s*/\s*M\s*/\s*L\b`, String.raw`\bUNVALIDATED\b`,
  "DIRECT EVIDENCE", "INFERENCE FROM CONVENTION", "DEVELOPER ASSERTION", "ACCEPTED UNKNOWN", "[Cc]annot Determine", "CANNOT DETERMINE",
  String.raw`\bTicket ID\b`, String.raw`\bpremortem\b`, String.raw`\bobligation_tickets\b`, String.raw`\bdl_ref\b`,
].join("|"));
const FROZEN_CONTRACT = "references/adp-index-1.md";
test("the skill text spells each level, value token, field label, and artifact key one way", () => {
  const under = (dir: string) => fs.readdirSync(path.join(ROOT, dir), {recursive: true, withFileTypes: true})
    .filter(e => e.isFile()).map(e => path.relative(ROOT, path.join(e.parentPath, e.name)).split(path.sep).join("/"));
  const files = ["SKILL.md", "README.md", "evals/evals.json", ...["references", "prompts", "packs", "output-styles"].flatMap(under)];
  assert.ok(files.includes(FROZEN_CONTRACT) && files.includes("output-styles/adp-base.md"), "the scan misses a file it must know");
  const hits: string[] = [];
  for (const f of files.filter(f => f !== FROZEN_CONTRACT)){
    fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").forEach((line, i) => { if (OLD_SPELLING.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`); });
  }
  assert.deepEqual(hits, []);
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
  assert.match(read("references/artifacts/decision-log.md"), /\*\*Confidence:\*\* HIGH \/ MED \/ LOW\n- \*\*Confidence basis:\*\* DIRECT-EVIDENCE \/ INFERENCE-FROM-CONVENTION \/ DEVELOPER-ASSERTION —/);
  assert.match(read("references/artifacts/obligation-ticket-list.md"), /^\| Ticket id \| Decision Log ref \|/m);
  assert.match(read("references/artifacts/knowledge-gap.md"), /^\| KNOWN \| INFERRED \(flagged\) \| CANNOT-DETERMINE \|$/m);
  assert.match(read("references/artifacts/pre-mortem.md"), /\| HIGH\/MED\/LOW \| HIGH\/MED\/LOW \|/);
  assert.match(read("references/phases/phase-9-obligations.md"), /every OPEN or UNKNOWN Decision Log entry/);
  for (const key of ["pre_mortem", "obligation_ticket_list"]) assert.match(read("references/prompt-template-annotated.yaml"), new RegExp(`#   ${key}$`, "m"));
});

// A person confirms every gate, and the model never does. A run that wrote its
// own confirmation could pass every gate with nobody reading the artifacts. So
// we fail any skill file that keeps a solo, one-shot, or forcing-function rule.
// We also fail a line that lets a filled prompt pass a gate, tells the model to
// confirm or fill a slot itself, or gives evals their own gate rule. An eval
// driver passes gates the way a person does, with a message after each gate
// question, so the skill text needs no rule for evals. Note: a word list
// cannot catch every paraphrase, so review still reads new gate text.
const SELF_CONFIRM = new RegExp([
  String.raw`\bsolo\b`, "one-shot", "forcing function", "someone other than the primary developer", "write the gate confirmation",
  String.raw`filled prompt[^.]*\bpasses\b`, String.raw`(confirm|authori[sz]e|slot)[^.]*yourself`, String.raw`yourself[^.]*(confirm|authori[sz]e|slot)`,
  String.raw`\beval[^.]*(confirm|continue)`,
].join("|"), "i");
test("a person confirms every gate, and no skill file lets the model confirm one", () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\s+/g, " ");
  const skill = read("SKILL.md");
  assert.match(skill, /## Gate authority A person confirms every gate, and you never do\./);
  // A refusal with no scope would also refuse the developer's own answer of
  // "go with your defaults", so the refusal covers only later gates.
  assert.match(skill, /An answer passes only the gate it follows\. A request to confirm later gates for the developer, to skip their stops, or to continue past them on your best assumption passes none of them\./);
  assert.doesNotMatch(skill, /or to continue on your best assumption does not pass a gate/);
  assert.match(skill, /A project may require a second person at the Phase 4 and Phase 7 gates\. That rule is the project's choice, and no run needs it by default\./);
  assert.match(skill, /\| The model never confirms a gate \| A person confirms every gate, in a message sent after the gate question\./);
  assert.match(skill, /\| No phase skipping \| A phase is skipped only when the developer confirms the skip at a gate, or declares it in `protocol\.defers` before the run\. The skip still becomes an unacknowledged assumption, logged immediately to the Decision Log at LOW confidence\. \|/);
  const slots = read("references/gate-slots.md");
  assert.match(slots, /An answer written before the gate, in the filled prompt or in the request, does not pass it\./);
  assert.match(slots, /That answer passes the gate even when it tells the run to go with its stated defaults\./);
  assert.doesNotMatch(slots, /or to continue on a best assumption, does not pass it either/);
  assert.match(slots, /Write the developer's name as `git config adp\.displayName` gives it\. When that key is unset, use `git config user\.name`\. When neither is set, ask the developer for the name\./);
  // A run reads files beyond the phase and artifact owners, such as the
  // failure-mode map and the annotated prompt, so we scan every tracked file
  // under references/ and not the owner list.
  const hits: string[] = [];
  for (const f of tracked().filter(f => f === "SKILL.md" || f.startsWith("references/"))){
    fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").forEach((line, i) => { if (SELF_CONFIRM.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`); });
  }
  assert.deepEqual(hits, []);
});

// The phase rules and templates left SKILL.md, so a citation that pairs
// SKILL.md with one of their names sends a maintainer to the wrong file. We
// skip this file, because its own patterns name both.
const MOVED = /section (vocabulary|order)|phase \d|template|obligation|closure|re-anchor|\bgate\b/i;
test("no citation of SKILL.md names text that moved to references/", () => {
  const hits: string[] = [];
  for (const f of tracked().filter(f => /^(src|scripts|references)\/|^README\.md$/.test(f) && f !== "scripts/tests/repo-contract.test.mts")){
    fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").forEach((line, i) => {
      if (line.includes("SKILL.md") && MOVED.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, []);
});

/* The vanilla pages and the browser-globals bundle are gone, so no tracked
   file may send a reader to one. Two kinds of file keep the names: the
   frozen parity prompts, which are data the validator reads byte for byte,
   and the launch test, which asserts that each retired route answers 404.
   We build the names from parts, so this file does not match itself. */
const RETIRED_PAGES = ["ADP-" + "Parser.html", "prompt-" + "builder.html", "mission-" + "control.html", "adp-" + "libs.js", "Artifact " + "Viewer"];
const KEEPS_RETIRED = (f: string) => f.startsWith("scripts/tests/fixtures/parity/") || f === "scripts/tests/launch.test.mts";

test("no tracked file outside the parity fixtures and the launch test names a retired page", () => {
  const hits: string[] = [];
  for (const f of tracked()){
    if (KEEPS_RETIRED(f) || !fs.existsSync(path.join(ROOT, f))) continue;
    const text = fs.readFileSync(path.join(ROOT, f), "utf8");
    text.split("\n").forEach((line, i) => { if (RETIRED_PAGES.some(r => line.includes(r))) hits.push(`${f}:${i + 1}: ${line.trim()}`); });
  }
  assert.deepEqual(hits, []);
});

/* Corpus text reaches the page as React text, which React escapes. Only a
   component that takes the parser library's escaped render may hand React a
   string of HTML, and this list names every such component. We read src/
   from disk, so a file git does not track yet still counts. */
const HTML_OWNERS = ["src/app/Inspector.tsx"];

function sourcesHolding(needle: RegExp): string[] {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, {withFileTypes: true})){
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && needle.test(fs.readFileSync(p, "utf8")))
        hits.push(path.relative(ROOT, p).split(path.sep).join("/"));
    }
  };
  walk(path.join(ROOT, "src"));
  return hits.sort();
}

test("no source file outside the owner list passes HTML to React", () => {
  assert.deepEqual(sourcesHolding(/dangerouslySetInnerHTML/), HTML_OWNERS);
});

/* The owner's prop takes the EscapedHtml brand. A cast is the only way to
   make a string carry it, so the parser library, which escapes every
   document character it renders, must be the only file that casts one. */
test("only the parser library makes a string into EscapedHtml", () => {
  assert.deepEqual(sourcesHolding(/as\s+EscapedHtml\b|<EscapedHtml>/), ["src/lib/adp-parser-lib.ts"]);
});
