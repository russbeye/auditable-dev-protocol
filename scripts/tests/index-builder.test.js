"use strict";

import {test} from "vitest";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const builder = require(path.join(__dirname, "..", "..", "src", "lib", "adp-index-builder-lib.ts"));
const indexLib = require(path.join(__dirname, "..", "..", "src", "lib", "adp-index-lib.ts"));

const CORPUS = path.join(__dirname, "fixtures", "corpus");
const GOLDEN = path.join(__dirname, "fixtures", "corpus-expected-index.json");
const OPTS = {project: "fixture-corpus", generated: "2026-08-20", source: "snapshot"};

// The filesystem walk lives here on the caller side, because the builder core
// only ever sees (path, text) pairs.
function readCorpus(root){
  const files = [];
  (function walk(dir){
    const entries = fs.readdirSync(dir, {withFileTypes: true})
      .sort((a, b) => a.name < b.name ? -1 : 1);
    for (const e of entries){
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else files.push({path: path.relative(root, p).split(path.sep).join("/"), text: fs.readFileSync(p, "utf8")});
    }
  })(root);
  return files;
}

function fixtureDoc(){
  return builder.buildIndex(readCorpus(CORPUS), OPTS);
}
function ticket(doc, id){
  return doc.tickets.find(t => t.id === id || t.dir === id);
}

test("golden: the fixture corpus serializes to the reviewed bytes", () => {
  assert.equal(indexLib.serializeIndex(fixtureDoc()), fs.readFileSync(GOLDEN, "utf8"));
});

test("the built fixture index passes the contract suite", () => {
  assert.deepEqual(indexLib.validateIndex(fixtureDoc()), []);
});

test("input order never reaches the output", () => {
  const files = readCorpus(CORPUS);
  const a = indexLib.serializeIndex(builder.buildIndex(files, OPTS));
  const b = indexLib.serializeIndex(builder.buildIndex(files.slice().reverse(), OPTS));
  assert.equal(a, b);
});

test("directory names split into date, id, and slug", () => {
  assert.deepEqual(builder.parseDirName("20260820-MC001-mission-control-shell"),
    {id: "MC001", date: "2026-08-20", slug: "mission-control-shell"});
  assert.deepEqual(builder.parseDirName("AV-001-toolbar-parity"),
    {id: "AV001", date: null, slug: "toolbar-parity"});
  assert.deepEqual(builder.parseDirName("misc-notes"),
    {id: null, date: null, slug: "misc-notes"});
  // A rollover date fails the calendar check, so the whole name is the slug.
  assert.deepEqual(builder.parseDirName("20260230-XX01-rollover"),
    {id: null, date: null, slug: "20260230-XX01-rollover"});
});

test("a declared block without a valid state falls back to inference", () => {
  const doc = builder.buildIndex([{
    path: "T-1-x/audit-log.md",
    text: "---\nstate: finished\npr: \"#9\"\n---\n# T\n\n## PR Summary\nprose\n"
  }], OPTS);
  const t = doc.tickets[0];
  assert.equal(t.state_source, "inferred");
  assert.equal(t.state, "in-review");
  assert.equal(t.pr, null);
});

test("declared front matter wins the lifecycle and fills pr and merged", () => {
  const t = ticket(fixtureDoc(), "FX001");
  assert.equal(t.state, "shipped");
  assert.equal(t.state_source, "declared");
  assert.equal(t.pr, "#42");
  assert.equal(t.merged, "2026-08-20");
  assert.equal(t.title, "Audit Log — FX-001 declared lifecycle");
});

test("the ladder infers closed, shipped, and open", () => {
  const doc = fixtureDoc();
  assert.equal(ticket(doc, "AV090").state, "closed");
  assert.equal(ticket(doc, "FX002").state, "shipped");
  assert.equal(ticket(doc, "FX002").state_source, "inferred");
  assert.equal(ticket(doc, "FX091").state, "open");
});

test("a duplicate canonical heading demotes with a suffixed key", () => {
  const secs = ticket(fixtureDoc(), "AV090").sections;
  const dup = secs.find(s => s.key === "sec-decision-log-1");
  assert.deepEqual(dup, {key: "sec-decision-log-1", title: "Decision Log", phase: null, canonical: false});
});

// A run logs from Phase 3 on, so its first Decision Log heading can sit above
// the Pre-Mortem Report. We grow one log the way a run writes it and check
// both phases at each step. The contract's phase is the highest canonical
// phase, and run_phase appears only while the run sits below it.
test("an early Decision Log heading leaves run_phase at the run's own phase until a Phase 4 section sits above a Decision Log, and phase stays the highest canonical phase", () => {
  const entry = id => [`### [${id}] a choice`, "- **Decision:** x", "- **Confidence:** HIGH", "- **Status:** OPEN", ""];
  const steps = [
    ["## Problem Statement", "x", ""],
    ["## Knowledge Gap Document", "x", "", "## Open Questions (resolve before Phase 3)", "1. q → a", ""],
    ["## Recommendation Brief", "x", "", "## Decision Log", "", ...entry("DL-001")],
    ["## Pre-Mortem Report", "x", "", "## Implementation Authorization", "All HIGH-likelihood items resolved: YES", ""],
    ["## Decision Log", "", ...entry("DL-002")],
  ];
  const p = "20261204-FX020-early-dl/audit-log.md";
  const seen = [];
  let text = "# Audit Log — FX-020\n\n";
  for (const step of steps){
    text += step.join("\n") + "\n";
    const t = builder.buildIndex([{path: p, text: text}], OPTS).tickets[0];
    seen.push([t.phase, t.run_phase ?? null, t.decisions.map(d => d.id).join(",")]);
  }
  assert.deepEqual(seen, [[1, null, ""], [2, null, ""], [5, 3, "DL-001"], [5, 4, "DL-001"], [5, null, "DL-001,DL-002"]]);
  assert.deepEqual(builder.lintCorpus([{path: p, text: text}]), []);
  const light = "# Audit Log — FX-021\n\n## Problem Statement\nx\n\n## Decision Log\n\n" + entry("DL-001").join("\n");
  assert.equal(builder.buildIndex([{path: "20261204-FX021-light/audit-log.md", text: light}], OPTS).tickets[0].phase, 5);
});

// A run can log a declared deferral at Phase 1, before any Phase 3 section.
// Its log looks like a light log until the run writes its next section, so
// the section below the heading is what tells the two shapes apart.
test("a Decision Log written at Phase 1 stops counting as Phase 5 once an earlier-phase section follows it", () => {
  const entry = id => `### [${id}] a choice\n- **Decision:** x\n- **Confidence:** HIGH\n- **Status:** OPEN\n\n`;
  const evidence = "## Verification record (2026-12-05)\nx\n\n";
  const steps = [
    "## Problem Statement\nx\n\n## Decision Log\n\n" + entry("DL-001"),
    "## Knowledge Gap Document\nx\n\n",
    "## Recommendation Brief\nx\n\n" + evidence,
    "## Pre-Mortem Report\nx\n\n## Implementation Authorization\nYES\n\n",
    "## Decision Log\n\n" + entry("DL-002"),
  ];
  const p = "20261205-FX026-phase-1-deferral/audit-log.md";
  const seen = [];
  let text = "# Audit Log — FX-026\n\n";
  for (const step of steps){
    text += step;
    const t = builder.buildIndex([{path: p, text: text}], OPTS).tickets[0];
    seen.push(t.run_phase ?? t.phase);
  }
  assert.deepEqual(seen, [5, 2, 3, 4, 5]);
  assert.deepEqual(builder.lintCorpus([{path: p, text: text}]),
    [{dir: "20261205-FX026-phase-1-deferral", id: "sec-verification-record-2026-12-05", finding: "misplaced", after: "sec-decision-log-1"}]);
  const skipped = "# Audit Log — FX-027\n\n## Problem Statement\nx\n\n## Knowledge Gap Document\nx\n\n## Decision Log\n\n" + entry("DL-001");
  assert.equal(builder.buildIndex([{path: "20261205-FX027-skip-3-4/audit-log.md", text: skipped}], OPTS).tickets[0].phase, 5);
});

// Before the next section lands, an early record and a light log have the
// same sections. Only the phase each card names in Created tells them apart,
// and a light log that later grows an earlier-phase section keeps Phase 5
// when its cards say it implemented.
test("a Decision Log with no Phase 3 section above it takes its phase from the Created phases its cards name", () => {
  const card = (id, created) => `### [${id}] a choice\n- **Decision:** x\n- **Confidence:** HIGH\n` +
    (created ? `- **Created:** 2026-12-05 / ${created}\n` : "") + "- **Status:** OPEN\n\n";
  const ticketOf = (name, body) => builder.buildIndex([{path: `20261205-${name}/audit-log.md`,
    text: "# Audit Log — " + name + "\n\n## Problem Statement\nx\n\n" + body}], OPTS).tickets[0];
  const phase = (name, body) => { const t = ticketOf(name, body); return t.run_phase ?? t.phase; };
  assert.equal(phase("FX028-deferral", "## Decision Log\n\n" + card("DL-001", "Phase 1")), 1);
  assert.equal(phase("FX029-skip-3", "## Knowledge Gap Document\nx\n\n## Decision Log\n\n" + card("DL-001", "Phase 2")), 2);
  assert.equal(phase("FX030-light", "## Decision Log\n\n" + card("DL-001", "Phase 5") + "## Open Questions\n1. q\n\n"), 5);
  assert.equal(phase("FX031-mixed", "## Decision Log\n\n" + card("DL-001", "Phase 1") + card("DL-002", "Phase 5")), 5);
  assert.equal(phase("FX032-review-round", "## Decision Log\n\n" + card("DL-001", "review round 2")), 5);
  assert.equal(phase("FX033-no-phase-then-p2", "## Decision Log\n\n" + card("DL-001", null) + "## Knowledge Gap Document\nx\n\n"), 2);
});

// The placement rule appends every entry at the end of the log, so an entry
// that names Phase 5 under an early heading was inserted above the Pre-Mortem
// Report. A Phase 4 entry there is allowed, and so is any entry under a
// heading that sits below a Phase 4 section.
test("an entry created at Phase 5 or later under an early Decision Log heading is a dl-placement advisory", () => {
  const card = (id, created) => `### [${id}] a choice\n- **Decision:** x\n- **Confidence:** HIGH\n- **Created:** 2026-12-05 / ${created}\n- **Status:** OPEN\n\n`;
  const text = "# Audit Log — FX-034\n\n## Problem Statement\nx\n\n## Recommendation Brief\nx\n\n## Decision Log\n\n" +
    card("DL-001", "Phase 3") + card("DL-002", "Phase 4") + card("DL-003", "Phase 5") + card("DL-004", "Phase 6") +
    "## Pre-Mortem Report\nx\n\n## Implementation Authorization\nYES\n\n## Decision Log\n\n" + card("DL-005", "Phase 5");
  assert.deepEqual(builder.lintCorpus([{path: "20261205-FX034-inserted/audit-log.md", text: text}]), [
    {dir: "20261205-FX034-inserted", id: "DL-003", finding: "dl-placement"},
    {dir: "20261205-FX034-inserted", id: "DL-004", finding: "dl-placement"}]);
  const light = "# Audit Log — FX-035\n\n## Problem Statement\nx\n\n## Decision Log\n\n" + card("DL-001", "Phase 5");
  assert.deepEqual(builder.lintCorpus([{path: "20261205-FX035-light/audit-log.md", text: light}]), []);
});

test("the contract's advisory paragraph and the ledger-integrity pack name the dl-placement kind", () => {
  assert.equal(builder.ADVISORY_KINDS.at(-1), "dl-placement");
  const spec = fs.readFileSync(path.join(__dirname, "..", "..", "references", "adp-index-1.md"), "utf8");
  assert.ok(spec.includes("(dl-placement,"), "adp-index-1.md lacks the dl-placement advisory");
  const pack = fs.readFileSync(path.join(__dirname, "..", "..", "packs", "ledger-integrity.pack.md"), "utf8");
  assert.ok(pack.includes("dl-placement {{advisory_counts.dl_placement}}"), "the pack lacks the count");
  assert.ok(pack.includes("A dl-placement"), "the pack does not say what the kind means");
});

// A full chain written to the placement rule must read like any other log.
// The ruling at the Phase 3 gate sits under the early heading, and the ledger
// sits after the ticket list, so both zones still have to catch their lines.
test("a full chain with an early Decision Log keeps every entry, ruling, and closure, and draws no advisory", () => {
  const entry = id => `### [${id}] a choice\n- **Decision:** x\n- **Confidence:** HIGH\n- **Status:** OPEN\n\n`;
  const text = "# Audit Log — FX-022\n\n" +
    "## Problem Statement\nx\n\n## Knowledge Gap Document\nx\n\n## Recommendation Brief\nx\n\n" +
    "## Decision Log\n\n" + entry("DL-001") + entry("DL-002") +
    "## Pre-Mortem Report\n\n> Phase 3 gate confirmed.\n- **DL-002 CLOSED 2026-12-05 → INVALIDATED.** The developer rejected it at the gate.\n\nx\n\n" +
    "## Implementation Authorization\nAll HIGH-likelihood items resolved: YES\n\n" +
    "## Decision Log\n\n" + entry("DL-003") +
    "## Test Adversary Document\nx\n\n## Confidence-Weighted PR Summary\nx\n\n## Deployment Risk Statement\nx\n\n" +
    "## Obligation Ticket List\n" +
    "| Ticket ID | Decision Log ref | Assumption to validate | Priority | Exit condition | Observation window |\n" +
    "|---|---|---|---|---|---|\n" +
    "| OT-FX022-1 | DL-003 | a | P2 | quiet → VALIDATED | 2026-12-30 |\n\n" +
    "## Ledger — post-merge (2026-12-06)\n" +
    "- **OT-FX022-1 CLOSED 2026-12-06 → VALIDATED.** quiet\n" +
    "- **DL-001 CLOSED 2026-12-06 → VALIDATED.** held\n";
  const p = "20261205-FX022-early-dl-chain/audit-log.md";
  const t = builder.buildIndex([{path: p, text: text}], OPTS).tickets[0];
  assert.equal(t.phase, 9);
  assert.deepEqual(t.decisions.map(d => [d.id, d.outcome ?? null]),
    [["DL-001", "VALIDATED"], ["DL-002", "INVALIDATED"], ["DL-003", null]]);
  assert.deepEqual(t.watches.map(w => [w.wid, w.due, w.outcome]), [["OT-FX022-1", "2026-12-30", "VALIDATED"]]);
  assert.deepEqual(builder.lintCorpus([{path: p, text: text}]), []);
});

// Evidence belongs after implementation starts. An early Decision Log heading
// sits at Phase 3, so evidence below it but above the Pre-Mortem Report is
// still too early, and the lint points at the heading where Phase 5 starts.
test("an evidence section below an early Decision Log heading but above the Phase 4 sections is misplaced", () => {
  const entry = id => `### [${id}] a choice\n- **Decision:** x\n- **Confidence:** HIGH\n- **Status:** OPEN\n\n`;
  const evidence = "## Verification record (2026-12-05)\nx\n\n";
  const early = "## Problem Statement\nx\n\n## Recommendation Brief\nx\n\n## Decision Log\n\n" + entry("DL-001");
  const later = "## Pre-Mortem Report\nx\n\n## Implementation Authorization\nYES\n\n## Decision Log\n\n" + entry("DL-002");
  const lint = (name, body) => builder.lintCorpus([{path: `20261205-${name}/audit-log.md`, text: "# Audit Log — " + name + "\n\n" + body}]);
  assert.deepEqual(lint("FX023-early-evidence", early + evidence + later),
    [{dir: "20261205-FX023-early-evidence", id: "sec-verification-record-2026-12-05", finding: "misplaced", after: "sec-decision-log-1"}]);
  assert.deepEqual(lint("FX024-late-evidence", early + later + evidence), []);
  assert.deepEqual(lint("FX025-light-evidence", "## Problem Statement\nx\n\n## Decision Log\n\n" + entry("DL-001") + evidence), []);
});

test("a companion attributes to its phase but never clears missing", () => {
  const t = ticket(fixtureDoc(), "FX002");
  const oq = t.sections.find(s => s.title === "Open Questions");
  assert.equal(oq.phase, 2);
  assert.ok(t.missing.includes("Knowledge Gap"));
});

test("fenced text neither cites nor cards", () => {
  const t = ticket(fixtureDoc(), "AV090");
  assert.equal(t.decisions.length, 1);
  assert.deepEqual(t.refs["sec-decision-log"], ["DL-001"]);
});

test("placeholders never reach refs or dl lists", () => {
  const doc = fixtureDoc();
  const t = ticket(doc, "AV090");
  assert.deepEqual(t.watches[1].dl, []);
  assert.equal(indexLib.serializeIndex(doc).includes("DL-XXX"), false);
});

test("a dash-only obligation row is an empty row, not a watch", () => {
  const t = ticket(fixtureDoc(), "AV090");
  assert.equal(t.watches.length, 2);
  assert.equal(t.watches.some(w => w.wid === "—"), false);
});

test("a watch anchors exactly when its window holds a date", () => {
  const doc = fixtureDoc();
  const legacy = ticket(doc, "AV090").watches[0];
  assert.equal(legacy.due, null);
  assert.equal(legacy.anchored, false);
  assert.equal(legacy.window, "60 days after merge");
  assert.equal(ticket(doc, "FX001").watches[0].due, "2026-10-15");
  assert.equal(ticket(doc, "FX002").watches[0].due, "2026-12-01");
});

test("a closure record lands on its row, and the first ruling wins", () => {
  // The fixture carries a second, contradictory CLOSED line for this wid;
  // pinning the first ruling's date and outcome proves it lost.
  const w = ticket(fixtureDoc(), "FX003").watches[0];
  assert.equal(w.closed, "2026-09-10");
  assert.equal(w.outcome, "VALIDATED");
});

test("a re-anchor fills only a null anchor", () => {
  const ws = ticket(fixtureDoc(), "FX003").watches;
  assert.equal(ws[1].due, "2026-12-24");
  assert.equal(ws[1].anchored, true);
  assert.equal(ws[1].window, "45 days after merge");
  // The row's own window date is the anchor of record, so the re-anchor
  // line aimed at this watch lands nowhere.
  assert.equal(ws[2].due, "2026-12-01");
  // Both re-anchor lines aimed at the first watch carry a bad date in one
  // slot or the other, and the one calendar gate rejects each.
  assert.equal(ws[0].due, null);
});

test("phantom, dateless, badly dated, and fenced ledger lines harvest nothing", () => {
  const t = ticket(fixtureDoc(), "FX003");
  assert.equal(t.watches.some(w => w.wid === "OT-FX003-9"), false);
  assert.equal("closed" in t.watches[2], false);
  assert.equal("outcome" in t.watches[2], false);
});

test("a watch record above the ticket list is prose", () => {
  // The fixture closes its third watch with a well-formed, well-dated line
  // sitting in the Decision Log section, before any watch table exists.
  const t = ticket(fixtureDoc(), "FX003");
  assert.equal("closed" in t.watches[2], false);
  assert.deepEqual(t.refs["sec-decision-log"], ["DL-001", "OT-FX003-3", "DL-002"]);
});

test("a ruling lands on its card and the status stays verbatim", () => {
  const d = ticket(fixtureDoc(), "FX003").decisions[0];
  assert.equal(d.closed, "2026-09-12");
  assert.equal(d.outcome, "VALIDATED");
  assert.equal(d.status, "OPEN");
});

test("the ruling zone opens at the Decision Log, not the ticket list", () => {
  // The fixture rules DL-002 twice: once above the Decision Log (prose) and
  // once inside it. The landed date proves which line counted.
  const d = ticket(fixtureDoc(), "FX003").decisions[1];
  assert.equal(d.closed, "2026-09-06");
  assert.equal(d.outcome, "VALIDATED");
});

test("a ruling lands on a ticket that has no watch table", () => {
  const doc = builder.buildIndex([{path: "T-2-y/audit-log.md", text: [
    "# T", "",
    "## Decision Log", "",
    "### [DL-001] d",
    "- **Decision:** x",
    "- **Confidence:** LOW",
    "- **Status:** OPEN", "",
    "- **DL-001 CLOSED 2026-09-01 → INVALIDATED.** Ruled in review, before phase 9 existed.", ""
  ].join("\n")}], OPTS);
  const d = doc.tickets[0].decisions[0];
  assert.equal(d.outcome, "INVALIDATED");
  assert.equal(d.status, "OPEN");
});

test("a closure freezes the row, so no later anchor applies to a closed watch", () => {
  const doc = builder.buildIndex(lintLog([
    "- **OT-1 CLOSED 2026-09-01 → VALIDATED.** Done.",
    "- **OT-1 RE-ANCHORED 2026-09-02 → 2026-12-01.** The closure already ended this watch."
  ]), OPTS);
  const w = doc.tickets[0].watches[0];
  assert.equal(w.due, null);
  assert.equal(w.anchored, false);
  assert.equal(w.closed, "2026-09-01");
});

test("an anchor written before the closure keeps the date the watch carried while live", () => {
  const doc = builder.buildIndex(lintLog([
    "- **OT-1 RE-ANCHORED 2026-09-01 → 2026-10-12.** The window gains its date.", "",
    "## Ledger — later sweep", "",
    "- **OT-1 CLOSED 2026-10-13 → VALIDATED.** The window ended quiet."
  ]), OPTS);
  const w = doc.tickets[0].watches[0];
  assert.equal(w.due, "2026-10-12");
  assert.equal(w.anchored, true);
  assert.equal(w.closed, "2026-10-13");
});

test("lintCorpus reports the ledger's silent failures by kind", () => {
  const d = "20260827-FX003-closed-watches";
  assert.deepEqual(builder.lintCorpus(readCorpus(CORPUS)), [
    {dir: d, id: "OT-FX003-9", finding: "phantom"},
    {dir: d, id: "DL-009", finding: "phantom"},
    {dir: d, id: "OT-FX003-1", finding: "contradiction"},
    // The fixture's valid re-anchor aims at a row-anchored watch, so the
    // silent refusal now speaks.
    {dir: d, id: "OT-FX003-3", finding: "dead-anchor"},
    // The early in-Decision-Log record and the dark-guard lines are closure
    // intent that never landed, one finding per id.
    {dir: d, id: "OT-FX003-3", finding: "near-miss"},
    {dir: d, id: "OT-FX003-1", finding: "near-miss"},
    // The misc-notes fixture carries a raw NUL inside a code span on purpose,
    // so it is the staged control-byte carrier and names the log and the byte.
    {dir: "misc-notes", id: "misc-notes/audit-log.md", finding: "control-byte", offset: 49}
  ]);
});

// A one-ticket corpus for lint cases the fixture corpus does not carry. The
// table holds live unanchored watches beside whatever lines the case needs.
function lintLog(lines, extraRows){
  return [{path: "T-1-x/audit-log.md", text: [
    "# T", "",
    "## Obligation Ticket List", "",
    "| Ticket ID | Decision Log ref | Assumption to validate | Priority | Exit condition | Observation window |",
    "|---|---|---|---|---|---|",
    "| OT-1 | DL-001 | w | LOW | x | 60 days after merge |"
  ].concat(extraRows || [], "", lines, "").join("\n")}];
}

test("prose that merely ends in an id shape raises nothing", () => {
  assert.deepEqual(builder.lintCorpus(lintLog([
    "The PILOT-1 CLOSED the loop last week."
  ])), []);
  // The control: the same id standing free is real intent.
  assert.deepEqual(builder.lintCorpus(lintLog([
    "OT-1 CLOSED without ever writing the date."
  ])), [{dir: "T-1-x", id: "OT-1", finding: "near-miss"}]);
});

test("every intent on a line is seen, not just the first", () => {
  const files = lintLog(["OT-1 CLOSED and OT-9 CLOSED at the same review."],
    ["| OT-9 | DL-001 | w | LOW | x | — |"]);
  assert.deepEqual(builder.lintCorpus(files), [
    {dir: "T-1-x", id: "OT-1", finding: "near-miss"},
    {dir: "T-1-x", id: "OT-9", finding: "near-miss"}
  ]);
});

test("an anchor landing on a closed watch is a dead anchor", () => {
  assert.deepEqual(builder.lintCorpus(lintLog([
    "- **OT-1 CLOSED 2026-09-01 → VALIDATED.** Done.",
    "- **OT-1 RE-ANCHORED 2026-09-02 → 2026-12-01.** The closure already ended this watch."
  ])), [{dir: "T-1-x", id: "OT-1", finding: "dead-anchor"}]);
});

test("a watch re-anchored and then closed raises nothing", () => {
  assert.deepEqual(builder.lintCorpus(lintLog([
    "- **OT-1 RE-ANCHORED 2026-09-01 → 2026-10-12.** The window gains its date.", "",
    "## Ledger — later sweep", "",
    "- **OT-1 CLOSED 2026-10-13 → VALIDATED.** The window ended quiet."
  ])), []);
});

test("lintCorpus enumerates watch ids the ledger grammar cannot address", () => {
  const files = [{path: "T-1-x/audit-log.md", text: [
    "# T", "",
    "## Obligation Ticket List", "",
    "| Ticket ID | Decision Log ref | Assumption to validate | Priority | Exit condition | Observation window |",
    "|---|---|---|---|---|---|",
    "| PB011-OT1 | DL-001 | w | LOW | x | — |", ""
  ].join("\n")}];
  assert.deepEqual(builder.lintCorpus(files),
    [{dir: "T-1-x", id: "PB011-OT1", finding: "wid-shape"}]);
});

// A one-ticket corpus made of headings alone, for the placement cases.
function orderLog(titles){
  return [{path: "T-1-x/audit-log.md",
    text: "# T\n\n" + titles.map(t => "## " + t + "\n\nbody\n").join("\n")}];
}

test("a companion ahead of its place is a misplaced advisory naming the key it should follow", () => {
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Problem Statement", "Verification record (2026-09-01)", "Decision Log",
    "Review Response — PR #1", "Test Adversary Document", "Obligation Ticket List",
    "Sweep amendment — 2026-09-14"
  ])), [
    {dir: "T-1-x", id: "sec-verification-record-2026-09-01", finding: "misplaced", after: "sec-decision-log"},
    {dir: "T-1-x", id: "sec-review-response-pr-1", finding: "misplaced", after: "sec-obligation-ticket-list"}
  ]);
});

// The fourteen canonical headings in phase order, for the review-zone cases.
const CHAIN = ["Problem Statement", "Knowledge Gap Document", "Open Questions (resolve before Phase 3)",
  "Recommendation Brief", "Pre-Mortem Report", "Implementation Authorization", "Decision Log",
  "Test Adversary Document", "PR Summary", "🚩 Mandatory Review Items (LOW-confidence decisions)",
  "Residual Risk", "Test Coverage Gaps", "Deployment Risk Statement", "Obligation Ticket List"];

test("a review that names no PR answers a gate, so the chain growing past it raises nothing", () => {
  // MC-005 and MC-006 answered browser checks at the Phase 7 and Phase 6
  // gates, and the chain then grew past them.
  const at = (title, before) => {
    const t = CHAIN.slice();
    t.splice(t.indexOf(before), 0, title);
    return t;
  };
  assert.deepEqual(builder.lintCorpus(orderLog(at("Review Response — developer browser check (2026-10-16)",
    "Deployment Risk Statement"))), []);
  assert.deepEqual(builder.lintCorpus(orderLog(at("Review Response — Phase 6 gate browser check (2026-10-18)",
    "PR Summary"))), []);
  assert.deepEqual(builder.lintCorpus(orderLog(["Problem Statement", "Decision Log",
    "Review finding — developer browser check (2026-10-16)"])), []);
});

test("a PR review round above a complete chain still raises misplaced", () => {
  const titles = CHAIN.slice();
  titles.splice(titles.length - 1, 0, "Review findings — PR #7 round 1 (2026-10-20)");
  assert.deepEqual(builder.lintCorpus(orderLog(titles)), [{dir: "T-1-x",
    id: "sec-review-findings-pr-7-round-1-2026-10-20", finding: "misplaced", after: "sec-obligation-ticket-list"}]);
});

test("evidence beside the artifact that cites it, and companions after the chain, raise nothing", () => {
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Problem Statement", "Decision Log", "Differential corpus render (Phase 6 falsification run)",
    "Test Adversary Document", "PR Summary", "Requirement coverage", "Residual Risk",
    "Obligation Ticket List", "Run status", "Review Response — PR #1", "Post-merge note",
    "Sweep amendment — 2026-09-14"
  ])), []);
});

test("ad hoc sections and canonical repeats are not governed", () => {
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Context", "Problem Statement", "Decision Log", "Decision Log", "Compatibility statement",
    "Obligation Ticket List"
  ])), []);
});

test("evidence takes the Decision Log as its only zone, and has none without one", () => {
  // Without a Decision Log the rule gives evidence no place, so the lint
  // must not send a Phase 6 render past the ticket list.
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Problem Statement", "Test Adversary Document", "Verification record", "Obligation Ticket List"
  ])), []);
  // A Decision Log after the ticket list still opens the evidence zone.
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Problem Statement", "Obligation Ticket List", "Verification record", "Decision Log", "Files changed"
  ])), [{dir: "T-1-x", id: "sec-verification-record", finding: "misplaced", after: "sec-decision-log"}]);
});

test("without a ticket list the chain ends at the last canonical section, and a later stage is tail", () => {
  assert.deepEqual(builder.lintCorpus(orderLog(["Problem Statement", "Run status", "Decision Log"])),
    [{dir: "T-1-x", id: "sec-run-status", finding: "misplaced", after: "sec-decision-log"}]);
  assert.deepEqual(builder.lintCorpus(orderLog(["Problem Statement", "Decision Log", "Run status"])), []);
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Problem Statement", "Decision Log", "Obligation Ticket List",
    "Stage 2 — more (run start 2026-09-01)", "Decision Log — Stage 2", "Review Response — PR #2",
    "Obligation Ticket List — Stage 2", "Ledger — round 2"
  ])), []);
  // A second stage that resumes a chain left short of Phase 9 grows the
  // chain past the first stage's companions, which references/sections.md says take the
  // advisory and stay put.
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Problem Statement", "Decision Log", "Stage 2 — more (run start 2026-09-01)",
    "Deployment Risk Statement — Stage 2", "Obligation Ticket List — Stage 2"
  ])), [{dir: "T-1-x", id: "sec-stage-2-more-run-start-2026-09-01", finding: "misplaced",
         after: "sec-obligation-ticket-list-stage-2"}]);
});

test("references/sections.md's section order convention names the lint kind that enforces it", () => {
  const sections = fs.readFileSync(path.join(__dirname, "..", "..", "references", "sections.md"), "utf8");
  const at = sections.indexOf("### Section order");
  assert.ok(at > -1, "references/sections.md lacks the Section order subsection");
  const sub = sections.slice(at);
  assert.ok(sub.includes("`misplaced`") && sub.includes("`after`"), "the subsection must name the finding and its field");
  assert.ok(sub.includes("`PR #N`"), "the subsection must name the PR form that puts a review after the chain");
});

test("the contract's advisory paragraph names the PR form the review zone reads", () => {
  const spec = fs.readFileSync(path.join(__dirname, "..", "..", "references", "adp-index-1.md"), "utf8");
  const at = spec.indexOf("(misplaced,");
  assert.ok(at > -1, "adp-index-1.md lacks the misplaced advisory");
  assert.ok(spec.slice(at, spec.indexOf("(control-byte", at)).includes("`PR #N`"),
    "the misplaced advisory must name the PR form");
});

// A one-ticket corpus of one section with the given body, for the encoding cases.
function bodyLog(body){
  return [{path: "T-1-x/audit-log.md", text: "# T\n\n## Scratch\n\n" + body + "\n"}];
}

test("a raw control byte is a control-byte advisory naming the log and its UTF-8 byte offset", () => {
  // The arrow before the byte is three bytes and one code unit, so the byte
  // offset a byte tool takes differs from the string index.
  const files = bodyLog("→ `a\u0000b`");
  const at = files[0].text.indexOf("\u0000");
  const bytes = Buffer.byteLength(files[0].text.slice(0, at));
  assert.notEqual(bytes, at);
  assert.deepEqual(builder.lintCorpus(files),
    [{dir: "T-1-x", id: "T-1-x/audit-log.md", finding: "control-byte", offset: bytes}]);
  // A surrogate pair is four bytes and two code units.
  const emoji = bodyLog("😀\u0001");
  assert.equal(builder.lintCorpus(emoji)[0].offset,
    Buffer.byteLength(emoji[0].text.slice(0, emoji[0].text.indexOf("\u0001"))));
  // Every byte reports, in document order, and DEL counts as a control.
  assert.deepEqual(builder.lintCorpus(bodyLog("\u001b x \u007f")).map(f => f.offset), [17, 21]);
});

test("tab, newline, carriage return, and the escaped form raise nothing", () => {
  assert.deepEqual(builder.lintCorpus(bodyLog("a\tb\r\nc")), []);
  assert.deepEqual(builder.lintCorpus(bodyLog("`\\u0000` escaped, never raw")), []);
});

test("escaping a control byte in place moves no index metadata", () => {
  const raw = fs.readFileSync(path.join(CORPUS, "misc-notes", "audit-log.md"), "utf8");
  const escaped = raw.replace("\u0000", "\\u0000");
  assert.notEqual(raw, escaped);
  const build = text => indexLib.serializeIndex(builder.buildIndex([{path: "misc-notes/audit-log.md", text: text}], OPTS));
  assert.equal(build(escaped), build(raw));
  assert.deepEqual(builder.lintCorpus([{path: "misc-notes/audit-log.md", text: escaped}]), []);
});

test("a latin1 read of a ledger log un-harvests every closure the UTF-8 read finds", () => {
  // This is the trap references/failure-modes.md names under "Reading the
  // corpus". The arrow decodes as three characters, so no ledger line matches.
  const p = "20260827-FX003-closed-watches/audit-log.md";
  const utf8 = fs.readFileSync(path.join(CORPUS, p), "utf8");
  const latin1 = Buffer.from(utf8, "utf8").toString("latin1");
  const closed = text => builder.buildIndex([{path: p, text: text}], OPTS).tickets[0].watches.filter(w => w.closed).length;
  assert.ok(closed(utf8) > 0);
  assert.equal(closed(latin1), 0);
});

test("SKILL.md's Encoding subsection names the lint kind and its field", () => {
  const skill = fs.readFileSync(path.join(__dirname, "..", "..", "SKILL.md"), "utf8");
  const at = skill.indexOf("### Encoding");
  assert.ok(at > -1, "SKILL.md lacks the Encoding subsection");
  const sub = skill.slice(at, skill.indexOf("## Core principles", at));
  assert.ok(sub.includes("`control-byte`") && sub.includes("`offset`"), "the subsection must name the finding and its field");
});

test("legacy logs carry no closure keys at all", () => {
  const doc = fixtureDoc();
  for (const id of ["FX001", "FX002", "AV090"]){
    for (const w of ticket(doc, id).watches){
      assert.equal("closed" in w, false, id + " should stay ledger-free");
    }
  }
});

test("a supersedes field harvests as a backlink, and a placeholder drops the key", () => {
  const doc = fixtureDoc();
  const fx = ticket(doc, "FX001");
  assert.equal("supersedes" in fx.decisions[0], false);
  assert.deepEqual(fx.decisions[1].supersedes, ["DL-001"]);
  assert.equal("supersedes" in ticket(doc, "AV090").decisions[0], false);
});

// One log, built on its own, when the assertion is about a shape the fixture
// corpus does not carry.
function oneTicket(dir, lines){
  return builder.buildIndex([{path: dir + "/audit-log.md", text: lines.join("\n")}], OPTS).tickets[0];
}

test("a monitoring signal harvests as the folded field line, and a card without one carries no key", () => {
  const doc = fixtureDoc();
  assert.equal(ticket(doc, "AV090").decisions[0].signal,
    "A second decision card in this fixture — fires at one card — distinguishes: a card in another fixture log, which belongs to its own ticket.");
  assert.equal(ticket(doc, "FX004").decisions[1].signal.startsWith("UNOBSERVABLE — "), true);
  assert.equal("signal" in ticket(doc, "FX004").decisions[0], false);
  assert.equal("signal" in ticket(doc, "FX001").decisions[0], false);
});

test("a wrapped monitoring signal folds to one space-joined line", () => {
  const t = oneTicket("20260901-SIG1-wrapped", ["# T", "", "## Decision Log", "",
    "### [DL-001] wrapped field", "- **Decision:** x", "- **Confidence:** HIGH",
    "- **Monitoring signal:** the error rate on checkout above 2%",
    "  for five minutes — fires at the fifth minute —",
    "  distinguishes: a traffic spike, which moves the count and not the rate",
    "- **Status:** OPEN", ""]);
  assert.equal(t.decisions[0].signal,
    "the error rate on checkout above 2% for five minutes — fires at the fifth minute — distinguishes: a traffic spike, which moves the count and not the rate");
});

test("a card that states no signal at all emits no key, blank field included", () => {
  const t = oneTicket("20260901-SIG2-blank", ["# T", "", "## Decision Log", "",
    "### [DL-001] blank field", "- **Decision:** x", "- **Confidence:** HIGH",
    "- **Monitoring signal:**", "- **Status:** OPEN", ""]);
  assert.equal("signal" in t.decisions[0], false);
});

test("every additive key on a card keeps ascending order however many land", () => {
  const t = oneTicket("20260901-KO1-key-order", ["# T", "", "## Decision Log", "",
    "### [DL-002] all four additive keys", "- **Supersedes:** DL-001",
    "- **Decision:** x", "- **Confidence:** HIGH",
    "- **Monitoring signal:** the count — fires at one",
    "- **Created:** 2026-09-01 / Phase 5", "- **Status:** OPEN", "",
    "- **DL-002 CLOSED 2026-09-10 → VALIDATED.** Ruled on the record.", ""]);
  assert.deepEqual(Object.keys(t.decisions[0]),
    ["id", "title", "confidence", "basis", "status", "created",
     "closed", "outcome", "signal", "supersedes"]);
  assert.deepEqual(indexLib.validateIndex(
    builder.buildIndex([{path: "20260901-KO1-key-order/audit-log.md",
      text: ["# T", "", "## Decision Log", "", "### [DL-002] all four additive keys",
        "- **Supersedes:** DL-001", "- **Decision:** x", "- **Confidence:** HIGH",
        "- **Monitoring signal:** the count — fires at one",
        "- **Created:** 2026-09-01 / Phase 5", "- **Status:** OPEN", "",
        "- **DL-002 CLOSED 2026-09-10 → VALIDATED.** Ruled on the record.", ""].join("\n")}],
      OPTS)), []);
});

test("a Pre-Mortem table harvests every row with a failure mode, whatever its anchor cell says", () => {
  const t = ticket(fixtureDoc(), "FX004");
  assert.deepEqual(t.premortem.map(r => [r.mode.slice(0, 24), r.likelihood, r.implemented_at]), [
    ["A kind is missing from t", "L", "`renderViewerGolden`"],
    ["The fixture drifts from ", "M", "PENDING"],
    ["A reader takes this fixt", "L", "—"]]);
  // The row's own Monitoring signal cell rides along, because a card may
  // point at the row instead of stating a signal of its own.
  assert.deepEqual(t.premortem.map(r => r.signal.slice(0, 14)),
    ["The count test", "The count test", "A fixture meas"]);
});

test("a log with no Pre-Mortem table carries no premortem key", () => {
  const doc = fixtureDoc();
  for (const id of ["FX001", "FX002", "FX003", "AV090", "misc-notes"])
    assert.equal("premortem" in ticket(doc, id), false, id);
});

test("a renamed Pre-Mortem column harvests nothing rather than a wrong cell", () => {
  const rows = ["| The build breaks | M | H | Mitigation: a test | the suite — fires at one | PENDING |", ""];
  const named = oneTicket("20260901-PM1-named", ["# T", "", "## Pre-Mortem Report", "",
    "| Failure mode | Likelihood | Impact | Developer response | Monitoring signal | Implemented at |",
    "|---|---|---|---|---|---|"].concat(rows));
  assert.deepEqual(named.premortem, [{mode: "The build breaks", likelihood: "M",
    signal: "the suite — fires at one", implemented_at: "PENDING"}]);
  const renamed = oneTicket("20260901-PM2-renamed", ["# T", "", "## Pre-Mortem Report", "",
    "| Failure mode | Likelihood | Impact | Developer response | Monitoring signal | Landed at |",
    "|---|---|---|---|---|---|"].concat(rows));
  assert.equal("premortem" in renamed, false);
});

test("Pre-Mortem columns resolve by name, so a reordered table harvests the right cells", () => {
  const t = oneTicket("20260901-PM3-reordered", ["# T", "", "## Pre-Mortem Report", "",
    "| Implemented at | Impact | Failure mode | Monitoring signal | Likelihood |",
    "|---|---|---|---|---|",
    "| PENDING | H | The build breaks | the suite — fires at one | M |", ""]);
  assert.deepEqual(t.premortem, [{mode: "The build breaks", likelihood: "M",
    signal: "the suite — fires at one", implemented_at: "PENDING"}]);
});

test("a table with no likelihood column harvests the empty string for it", () => {
  const t = oneTicket("20260901-PM4-no-likelihood", ["# T", "", "## Pre-Mortem Report", "",
    "| Failure mode | Implemented at |", "|---|---|",
    "| The build breaks | PENDING |", ""]);
  // A column the table omits harvests the empty string, signal included.
  assert.deepEqual(t.premortem,
    [{mode: "The build breaks", likelihood: "", signal: "", implemented_at: "PENDING"}]);
});

test("a Pre-Mortem table inside a fence harvests nothing, and an empty mode cell is an empty row", () => {
  const t = oneTicket("20260901-PM5-fenced", ["# T", "", "## Pre-Mortem Report", "",
    "```", "| Failure mode | Likelihood | Implemented at |", "|---|---|---|",
    "| the template's own row | H/M/L | PENDING |", "```", "",
    "| Failure mode | Likelihood | Implemented at |", "|---|---|---|",
    "| | — | — |", "| The build breaks | M | PENDING |", ""]);
  assert.deepEqual(t.premortem,
    [{mode: "The build breaks", likelihood: "M", signal: "", implemented_at: "PENDING"}]);
});

test("a Pre-Mortem table harvests wherever it sits, in document order across tables", () => {
  const t = oneTicket("20260901-PM6-two-tables", ["# T", "", "## Pre-Mortem Report", "",
    "| Failure mode | Likelihood | Implemented at |", "|---|---|---|",
    "| stage one fails | M | PENDING |", "",
    "## Review addendum", "",
    "| Failure mode | Likelihood | Implemented at |", "|---|---|---|",
    "| stage two fails | L | — |", ""]);
  assert.deepEqual(t.premortem.map(r => r.mode), ["stage one fails", "stage two fails"]);
});

test("block material after a card's fields never rides into a field value", () => {
  const doc = fixtureDoc();
  assert.equal(ticket(doc, "FX001").decisions[0].status, "VALIDATED");
  assert.equal(ticket(doc, "AV090").decisions[0].status, "OPEN");
  // The fenced token stays out of fields and refs alike, so it appears
  // nowhere in the serialized index.
  assert.equal(indexLib.serializeIndex(doc).includes("DL-777"), false);
});

test("created keeps the leading date and drops the phase suffix", () => {
  const dls = ticket(fixtureDoc(), "FX001").decisions;
  assert.equal(dls[0].created, "2026-08-15");
  assert.equal(dls[1].created, null);
});

test("FX004: every companion section lands non-canonical, and nothing is missing", () => {
  const t = ticket(fixtureDoc(), "FX004");
  assert.equal(t.state, "closed");
  assert.equal(t.state_source, "inferred");
  assert.equal(t.phase, 9);
  assert.deepEqual(t.missing, []);
  const companions = t.sections.slice(14);
  assert.deepEqual(companions.map(s => s.key), [
    "sec-requirement-coverage", "sec-run-status", "sec-review-response-pr-4-2026-09-12",
    "sec-post-merge-note-pr-4-merged-2026-09-13", "sec-sweep-amendment-2026-09-14", "sec-naming-note"]);
  assert.ok(companions.every(s => s.phase === null && s.canonical === false));
  assert.ok(t.sections.slice(0, 14).every(s => s.canonical === true));
  assert.deepEqual(t.decisions.map(d => [d.id, d.confidence, d.status]),
    [["DL-001", "HIGH", "VALIDATED"], ["DL-002", "LOW", "OPEN"]]);
  assert.deepEqual(t.watches.map(w => [w.wid, w.due, w.anchored, w.closed || null, w.outcome || null]),
    [["OT-FX004-1", "2026-10-13", true, null, null], ["OT-FX004-2", "2026-10-11", true, "2026-09-13", "VALIDATED"]]);
  assert.deepEqual(t.refs["sec-post-merge-note-pr-4-merged-2026-09-13"], ["OT-FX004-1", "OT-FX004-2"]);
  assert.deepEqual(t.refs["sec-review-response-pr-4-2026-09-12"], ["DL-002"]);
});

test("a corpus-root file is not a ticket", () => {
  const doc = fixtureDoc();
  assert.equal(doc.tickets.length, 7);
  assert.equal(doc.tickets.some(t => t.dir === "README.md"), false);
});

test("prompt-only and unmatched directories are real tickets", () => {
  const doc = fixtureDoc();
  const po = ticket(doc, "FX091");
  assert.equal(po.phase, 0);
  assert.equal(po.missing.length, 9);
  const misc = ticket(doc, "misc-notes");
  assert.equal(misc.id, null);
  assert.equal(misc.slug, "misc-notes");
  assert.equal(misc.title, null);
});

/* The live corpus is gitignored, so a fresh clone skips this and the fixture
   corpus stays the byte pin. Where the corpus exists, we hold it to the
   invariants that are true of any corpus: contract validity, determinism, and
   collision-free collapsed ids. The phantom sweep only reports, because a
   cross-ticket citation of a real id is legal data, not a defect. */
test("own corpus: the live .adp builds a valid, deterministic index", t => {
  const root = path.join(__dirname, "..", "..", ".adp");
  if (!fs.existsSync(root)) return t.skip(".adp is not present in this checkout");
  const files = readCorpus(root);
  const opts = {project: "auditable-dev-protocol", generated: "2026-08-24", source: "working-tree"};
  const doc = builder.buildIndex(files, opts);
  assert.deepEqual(indexLib.validateIndex(doc), []);
  assert.equal(indexLib.serializeIndex(doc),
    indexLib.serializeIndex(builder.buildIndex(files.slice().reverse(), opts)));
  const seen = new Set();
  for (const tk of doc.tickets){
    if (tk.id === null) continue;
    assert.equal(seen.has(tk.id), false, "collapsed id collision: " + tk.id);
    seen.add(tk.id);
  }
  let phantoms = 0;
  for (const tk of doc.tickets){
    const ids = new Set(tk.decisions.map(d => d.id));
    for (const toks of Object.values(tk.refs)){
      for (const tok of toks) if (tok.slice(0, 3) === "DL-" && !ids.has(tok)) phantoms++;
    }
  }
  t.annotate("phantom DL refs (cross-ticket or quoted ids): " + phantoms);
  // The watchboard's blind spot is an obligation-titled section whose table
  // does not open with Ticket ID, so we surface any such section here.
  const parser = require(path.join(__dirname, "..", "..", "src", "lib", "adp-parser-lib.ts"));
  const blind = [];
  for (const f of files){
    if (!f.path.endsWith("/audit-log.md")) continue;
    for (const sec of parser.parseSections(f.text).secs){
      if (!/obligation/i.test(sec.title)) continue;
      for (let i = 0; i < sec.body.length; i++){
        if (!parser.isTableStart(sec.body, i)) continue;
        const head = parser.splitRow(sec.body[i]);
        if (!head.some(h => /^ticket id$/i.test(h))) blind.push(f.path + " :: " + sec.title);
        break;
      }
    }
  }
  t.annotate("obligation sections with variant table headers: " + blind.length +
    (blind.length ? " (" + blind.join("; ") + ")" : ""));
});

// A dash window beside a dated re-review in the exit condition is the shape
// the Phase 9 window rule forbids. The default lintLog row keeps an undated
// exit cell, so the existing cases never see this kind.
const DASHED_ROW = "| OT-2 | DL-002 | w | LOW | Dated re-review on 2026-12-14 over the corpus → recorded acceptance | — |";

test("a dash window beside a dated exit condition is an undated-window advisory", () => {
  assert.deepEqual(builder.lintCorpus(lintLog([], [DASHED_ROW])),
    [{dir: "T-1-x", id: "OT-2", finding: "undated-window"}]);
});

test("a window that carries the date, a dated window, a landed re-anchor, and a closure raise nothing", () => {
  assert.deepEqual(builder.lintCorpus(lintLog([], [
    "| OT-2 | DL-002 | w | LOW | Dated re-review on 2026-12-14 → recorded acceptance | re-review 2026-12-14 |",
    "| OT-3 | DL-003 | w | LOW | Dated re-review on 2026-12-14 → recorded acceptance | 2026-12-14 |"
  ])), []);
  assert.deepEqual(builder.lintCorpus(lintLog([
    "- **OT-2 RE-ANCHORED 2026-09-14 → 2026-12-14.** The row names the date."
  ], [DASHED_ROW])), []);
  assert.deepEqual(builder.lintCorpus(lintLog([
    "- **OT-2 CLOSED 2026-09-14 → VALIDATED.** Done early."
  ], [DASHED_ROW])), []);
  // A dash beside an undated exit condition is still allowed. That row is a
  // ticket with neither a signal nor a re-review.
  assert.deepEqual(builder.lintCorpus(lintLog([], [
    "| OT-2 | DL-002 | w | LOW | Recorded acceptance when a consumer appears | — |"
  ])), []);
});

test("a re-anchor on a dash row fills its due and leaves the index shape alone", () => {
  const doc = builder.buildIndex(lintLog([
    "- **OT-2 RE-ANCHORED 2026-09-14 → 2026-12-14.** The row names the date."
  ], [DASHED_ROW]), OPTS);
  const w = doc.tickets[0].watches[1];
  assert.equal(w.due, "2026-12-14");
  assert.equal(w.anchored, true);
  assert.deepEqual(Object.keys(w), ["wid", "dl", "what", "due", "anchored", "window"]);
});

test("the Obligation Ticket List artifact file names the re-review window form and the lint kind", () => {
  const sub = fs.readFileSync(path.join(__dirname, "..", "..", "references", "artifacts", "obligation-ticket-list.md"), "utf8");
  assert.ok(sub.includes("re-review 2026-12-14") && sub.includes("`undated-window`"),
    "the Obligation Ticket List artifact file must name the re-review window form and the finding");
});

// references/sections.md allows one or two ad hoc sections per run, and a
// log is one run. The finding names the log, because the log as a whole
// breaks the limit, not its third section.
const AD_HOC_EXCESS = [{dir: "T-1-x", id: "T-1-x/audit-log.md", finding: "ad-hoc-excess"}];

test("a log with more ad hoc sections than the limit is one ad-hoc-excess advisory naming the log", () => {
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Problem Statement", "Context", "Naming note", "Compatibility statement", "Obligation Ticket List"
  ])), AD_HOC_EXCESS);
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Problem Statement", "One", "Two", "Three", "Four", "Five", "Obligation Ticket List"
  ])), AD_HOC_EXCESS);
});

test("a log at the limit raises nothing, however many stages it holds", () => {
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Problem Statement", "Context", "Obligation Ticket List", "Compatibility statement"
  ])), []);
  // The MC-001 shape: nine stages, two ad hoc sections across them in total.
  const stages = [];
  for (let n = 2; n <= 9; n++) stages.push("Stage " + n + " — more (run start 2026-09-01)",
    "Decision Log — Stage " + n, "Obligation Ticket List — Stage " + n);
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Problem Statement", "Decision Log", "Obligation Ticket List",
    "Ruling on the fifth finding (2026-08-27)", ...stages,
    "Sweep tickets opened — SWEEP-004 and SWEEP-005 (2026-09-08)"
  ])), []);
});

test("companion sections and canonical repeats never count toward the ad hoc limit", () => {
  assert.deepEqual(builder.lintCorpus(orderLog([
    "Problem Statement", "Problem Statement", "Decision Log", "Decision Log", "Context", "Obligation Ticket List",
    "Run status", "Review Response — PR #1", "Post-merge note", "Sweep amendment — 2026-09-14",
    "Ledger — round 2", "Naming note"
  ])), []);
});

test("headings inside a fence are not sections, so they never count as ad hoc", () => {
  const text = "# T\n\n## Problem Statement\n\nbody\n\n```\n## One\n## Two\n## Three\n```\n\n" +
    "## Obligation Ticket List\n\nbody\n";
  assert.deepEqual(builder.lintCorpus([{path: "T-1-x/audit-log.md", text: text}]), []);
});

test("a log with no canonical section is not a run, so its ad hoc sections raise nothing", () => {
  assert.deepEqual(builder.lintCorpus(orderLog(["Context", "Scratch", "Notes"])), []);
  // The control: one canonical section makes the same log a run.
  assert.deepEqual(builder.lintCorpus(orderLog(["Problem Statement", "Context", "Scratch", "Notes"])),
    AD_HOC_EXCESS);
});

test("the contract's advisory paragraph and the ledger-integrity pack name the ad-hoc-excess kind", () => {
  assert.ok(builder.ADVISORY_KINDS.includes("ad-hoc-excess"));
  const spec = fs.readFileSync(path.join(__dirname, "..", "..", "references", "adp-index-1.md"), "utf8");
  assert.ok(spec.includes("(ad-hoc-excess,"), "adp-index-1.md lacks the ad-hoc-excess advisory");
  const pack = fs.readFileSync(path.join(__dirname, "..", "..", "packs", "ledger-integrity.pack.md"), "utf8");
  assert.ok(pack.includes("ad-hoc-excess {{advisory_counts.ad_hoc_excess}}"), "the pack lacks the count");
  assert.ok(pack.includes("An ad-hoc-excess"), "the pack does not say what the kind means");
});

// A live log may pass the limit and be accepted as written, so this sweep
// only reports, the same way the phantom sweep does.
test("own corpus: the live .adp reports its ad-hoc-excess advisories", t => {
  const root = path.join(__dirname, "..", "..", ".adp");
  if (!fs.existsSync(root)) return t.skip(".adp is not present in this checkout");
  const over = builder.lintCorpus(readCorpus(root)).filter(f => f.finding === "ad-hoc-excess");
  t.annotate("ad-hoc-excess logs: " + over.length + (over.length ? " (" + over.map(f => f.id).join("; ") + ")" : ""));
});
