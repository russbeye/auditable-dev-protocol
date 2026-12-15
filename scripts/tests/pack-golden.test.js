/* The resume packs, end to end: the fill's three constructs and nothing
   else, the context's classifications over the fixture corpus, the shipped
   pack texts against the record, and one golden per pack, byte-compared.
   The composition lives in fixtures/packs/regen.js, which also rewrites the
   goldens after a deliberate change:

     node scripts/tests/fixtures/packs/regen.js

   Read the diff before committing it. A changed golden is a changed pack, a
   changed context, or a changed index shape, and the review should know
   which one it was. */
"use strict";

import {test} from "vitest";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const S = require("../../src/lib/adp-shell-lib.ts");
const R = require("./fixtures/packs/regen.js");

// ---- the fill ----

test("fillPack inserts values by path and renders a missing path empty", () => {
  const ctx = {a: "x", n: 0, o: {p: "deep", q: null}};
  assert.equal(S.fillPack("<{{a}}|{{n}}|{{o.p}}|{{o.q}}|{{o.zz}}|{{nope.deeper}}>", ctx),
    "<x|0|deep|||>");
});

test("fillPack repeats a list section per item with the item's keys over the context", () => {
  const ctx = {name: "outer", rows: [{name: "one", v: 1}, {v: 2}]};
  assert.equal(S.fillPack("{{#rows}}[{{name}}:{{v}}]{{/rows}}", ctx), "[one:1][outer:2]");
});

test("fillPack renders the inverse body on an empty list and nothing for the section", () => {
  const tpl = "{{#rows}}- {{v}}\n{{/rows}}{{^rows}}- none\n{{/rows}}";
  assert.equal(S.fillPack(tpl, {rows: []}), "- none\n");
  assert.equal(S.fillPack(tpl, {rows: [{v: 1}, {v: 2}]}), "- 1\n- 2\n");
  assert.equal(S.fillPack(tpl, {}), "- none\n");
});

test("fillPack renders a section over a present value once and its inverse when absent", () => {
  const tpl = "state{{#pr}} · pr {{pr}}{{/pr}}{{^pr}} · no pr{{/pr}}";
  assert.equal(S.fillPack(tpl, {pr: "#7"}), "state · pr #7");
  assert.equal(S.fillPack(tpl, {pr: null}), "state · no pr");
  assert.equal(S.fillPack(tpl, {}), "state · no pr");
});

test("fillPack leaves every other brace construct verbatim", () => {
  const tpl = "{{! note}} {{> partial}} {{a|b}} {{ spaced }} {{#x}}{{/y}} {{{a}}}";
  assert.equal(S.fillPack(tpl, {a: "A"}), "{{! note}} {{> partial}} {{a|b}} {{ spaced }} {{#x}}{{/y}} {A}");
});

test("fillPack never reads an inserted value as a construct, inside a list or an inverse", () => {
  const ctx = {index: {generated: "2026-11-20"}, rows: [{title: "quotes {{index.generated}} and {{path}}"}],
    top: "quotes {{index.generated}}", none: []};
  assert.equal(S.fillPack("{{#rows}}- {{title}}\n{{/rows}}", ctx), "- quotes {{index.generated}} and {{path}}\n");
  assert.equal(S.fillPack("{{^none}}{{top}}{{/none}}", ctx), "quotes {{index.generated}}");
  assert.equal(S.fillPack("{{#top}}{{top}}{{/top}}", ctx), "quotes {{index.generated}}");
});

test("packReadsTicket is true exactly when a pack reads a slot filled from the selected ticket", () => {
  assert.equal(S.packReadsTicket("{{index.generated}} {{#live_watches}}{{wid}}{{/live_watches}} {{watch_counts.live}}"), false);
  for (const slot of ["{{ticket.id}}", "{{#ticket.pr}}x{{/ticket.pr}}", "{{missing}}", "{{^open_decisions}}none{{/open_decisions}}", "{{#watches}}{{wid}}{{/watches}}"])
    assert.equal(S.packReadsTicket("corpus {{ticket_count}} " + slot), true, slot);
});

test("packSlots lists each construct once in first-use order, closers excluded", () => {
  const tpl = "{{a}} {{#rows}}{{a}} {{b}}{{/rows}} {{^rows}}none{{/rows}} {{a}}";
  assert.deepEqual(S.packSlots(tpl), ["{{a}}", "{{#rows}}", "{{b}}", "{{^rows}}"]);
});

// ---- the context ----

const fx = R.buildFixtureCorpus();
const idx = fx.index;
const ticket = id => idx.tickets.find(t => t.id === id);

test("a ruled entry and a closed watch are absent from the ticket's context", () => {
  // FX003's two cards say OPEN and the ledger rules both VALIDATED; its first
  // watch is closed. The pack must read the record the way the ledger does.
  const t = ticket("FX003");
  assert.equal(t.decisions.every(d => d.status === "OPEN"), true);
  const ctx = S.packContext(idx, t, idx.generated);
  assert.deepEqual(ctx.open_decisions, []);
  assert.deepEqual(ctx.watches.map(w => w.wid), ["OT-FX003-2", "OT-FX003-3"]);
  assert.deepEqual(ctx.watches.map(w => w.state), ["34D LEFT", "11D LEFT"]);
});

test("an open entry names its live cover, and the closed watch beside it is not live", () => {
  const ctx = S.packContext(idx, ticket("FX004"), idx.generated);
  assert.deepEqual(ctx.open_decisions, [{id: "DL-002", title: ticket("FX004").decisions[1].title,
    confidence: "LOW", created: "2026-09-11", watch: "OT-FX004-1"}]);
  assert.deepEqual(ctx.watches, [{wid: "OT-FX004-1", what: "Companions sit after the ticket list",
    dl: "DL-002", due: "2026-10-13", state: "OVERDUE 38D"}]);
  assert.equal(ctx.missing, "none");
  assert.equal(ctx.ticket.dir, "20260911-FX004-section-vocabulary");
});

test("the corpus-wide lists are the board's rows by state, in the board's order", () => {
  const ctx = S.packContext(idx, ticket("FX004"), idx.generated);
  assert.deepEqual(ctx.overdue.map(w => w.tid + " " + w.wid), ["FX004 OT-FX004-1", "FX001 OT-FX001-1"]);
  assert.deepEqual(ctx.soon.map(w => w.wid), ["OT-FX002-1", "OT-FX003-3"]);
  assert.deepEqual(ctx.unanchored.map(w => w.tid + " " + w.wid), ["AV090 OT-1", "AV090 OT-2"]);
  assert.equal(ctx.ticket_count, idx.tickets.length);
  assert.equal(ctx.index.generated, "2026-11-20");
});

test("no watch row carries window prose; dates come from due and anchored alone", () => {
  // OT-SWEEP006-1's exit condition: the packs read the window only through
  // due and anchored. An unanchored row shows its label and no date.
  const ctx = S.packContext(idx, ticket("AV090"), idx.generated);
  for (const list of [ctx.watches, ctx.overdue, ctx.soon, ctx.unanchored])
    for (const w of list) assert.equal("window" in w, false, w.wid);
  assert.deepEqual(ctx.watches.map(w => [w.due, w.state]), [["", "UNANCHORED"], ["", "UNANCHORED"]]);
});

test("the unwatched list is the ledger's rank-zero rows", () => {
  const D = require("../../src/lib/adp-derive-lib.ts");
  const want = D.ledgerRows(idx.tickets, idx.generated).decisions.filter(r => r.rank === 0)
    .map(r => r.tid + " " + r.id);
  const ctx = S.packContext(idx, null, idx.generated);
  assert.deepEqual(ctx.unwatched.map(r => r.tid + " " + r.id), want);
  // A null ticket renders every ticket slot empty and every ticket list empty.
  assert.equal(ctx.ticket, null);
  assert.deepEqual([ctx.missing, ctx.open_decisions, ctx.watches], ["", [], []]);
});

test("the live set, its calendar, and the counts are the board's rows and chips", () => {
  const ctx = S.packContext(idx, null, idx.generated);
  assert.deepEqual(ctx.live_watches.map(w => w.wid),
    ["OT-FX004-1", "OT-FX001-1", "OT-FX002-1", "OT-FX003-3", "OT-FX003-2", "OT-1", "OT-2"]);
  // The calendar is the dated live rows in due order, which the board's
  // day-based order already is; the undated two fall off it.
  assert.deepEqual(ctx.calendar.map(w => w.due),
    ["2026-10-13", "2026-10-15", "2026-12-01", "2026-12-01", "2026-12-24"]);
  assert.deepEqual(ctx.watch_counts, {live: 7, overdue: 2, soon: 2, upcoming: 1, unanchored: 2, closed: 2});
});

test("open entries age oldest first, undated last and named, each with its cover", () => {
  const ctx = S.packContext(idx, null, idx.generated);
  assert.deepEqual(ctx.open_by_age.map(r => [r.tid + " " + r.id, r.age, r.watch]), [
    ["AV090 DL-001", "142d", "OT-1"],
    ["FX004 DL-002", "70d", "OT-FX004-1"],
    ["FX001 DL-002", "undated", "OT-FX001-1"]]);
});

test("packBasisKind classifies a basis by its leading phrase", () => {
  assert.equal(S.packBasisKind("DIRECT EVIDENCE — the suite pins it"), "direct");
  assert.equal(S.packBasisKind("DIRECT-EVIDENCE — the suite pins it"), "direct");
  assert.equal(S.packBasisKind("INFERENCE-FROM-CONVENTION — the suite pins it"), "inference");
  assert.equal(S.packBasisKind("DEVELOPER-ASSERTION — the suite pins it"), "assertion");
  assert.equal(S.packBasisKind("Direct evidence for the markup; inference for the rest"), "direct");
  assert.equal(S.packBasisKind("INFERENCE FROM CONVENTION — one prior stage"), "inference");
  assert.equal(S.packBasisKind("DEVELOPER ASSERTION — rbeye said so"), "assertion");
  assert.equal(S.packBasisKind("MEASURED — a count"), "other");
  assert.equal(S.packBasisKind(null), "none");
  assert.equal(S.packBasisKind("  "), "none");
});

test("the evidence mix groups open entries by basis kind and counts them", () => {
  const ctx = S.packContext(idx, null, idx.generated);
  assert.deepEqual(ctx.basis_inference.map(r => r.id), ["DL-002"]);
  assert.deepEqual(ctx.basis_assertion.map(r => r.tid), ["AV090"]);
  assert.deepEqual(ctx.basis_none.map(r => r.tid + " " + r.id), ["FX001 DL-002"]);
  assert.deepEqual(ctx.basis_counts, {direct: 0, inference: 1, assertion: 1, other: 0, none: 1});
});

// Ten kinds over three tickets, deliberately out of order, so the grouping
// and both tiebreaks are pinned without a corpus that stages every kind.
const STAGED = [
  {dir: "misc-notes", id: "misc-notes/audit-log.md", finding: "control-byte", offset: 49},
  {dir: "20260815-FX001-declared-lifecycle", id: "sec-naming-note", finding: "misplaced", after: "sec-obligation-ticket-list"},
  {dir: "20260827-FX003-closed-watches", id: "OT-FX003-9", finding: "phantom"},
  {dir: "20260815-FX001-declared-lifecycle", id: "OT-FX001-1", finding: "undated-window"},
  {dir: "20260827-FX003-closed-watches", id: "OT-FX003-1", finding: "contradiction"},
  {dir: "20260815-FX001-declared-lifecycle", id: "OT-x y", finding: "wid-shape"},
  {dir: "20260827-FX003-closed-watches", id: "DL-009", finding: "phantom"},
  {dir: "20260827-FX003-closed-watches", id: "OT-FX003-3", finding: "dead-anchor"},
  {dir: "20260827-FX003-closed-watches", id: "OT-FX003-1", finding: "near-miss"},
  {dir: "20260827-FX003-closed-watches", id: "20260827-FX003-closed-watches/audit-log.md", finding: "ad-hoc-excess"},
  {dir: "20260815-FX001-declared-lifecycle", id: "DL-002", finding: "dl-placement"}];

test("advisories group by the contract's kind order, then by ticket and id", () => {
  const ctx = S.packContext(idx, null, idx.generated, STAGED);
  assert.deepEqual(ctx.advisories.map(a => [a.kind, a.tid, a.id, a.detail]), [
    ["phantom", "FX003", "DL-009", ""],
    ["phantom", "FX003", "OT-FX003-9", ""],
    ["contradiction", "FX003", "OT-FX003-1", ""],
    ["dead-anchor", "FX003", "OT-FX003-3", ""],
    ["near-miss", "FX003", "OT-FX003-1", ""],
    ["wid-shape", "FX001", "OT-x y", ""],
    ["misplaced", "FX001", "sec-naming-note", "after sec-obligation-ticket-list"],
    ["control-byte", "misc-notes", "misc-notes/audit-log.md", "byte 49"],
    ["undated-window", "FX001", "OT-FX001-1", ""],
    ["ad-hoc-excess", "FX003", "20260827-FX003-closed-watches/audit-log.md", ""],
    ["dl-placement", "FX001", "DL-002", ""]]);
  assert.deepEqual(ctx.advisory_counts, {phantom: 2, contradiction: 1, dead_anchor: 1,
    near_miss: 1, wid_shape: 1, misplaced: 1, control_byte: 1, undated_window: 1, ad_hoc_excess: 1,
    dl_placement: 1, total: 11});
});

test("a caller that passes no advisories gets the lists a clean sweep gives", () => {
  for (const arg of [undefined, []]){
    const ctx = S.packContext(idx, null, idx.generated, arg);
    assert.deepEqual(ctx.advisories, []);
    assert.equal(ctx.advisory_counts.total, 0);
    assert.equal(ctx.advisory_counts.phantom, 0);
  }
});

test("an advisory of an unknown kind counts in the total alone and leads the list", () => {
  const ctx = S.packContext(idx, null, idx.generated,
    [{dir: "misc-notes", id: "x", finding: "phantom"}, {dir: "misc-notes", id: "y", finding: "future-kind"}]);
  assert.deepEqual(ctx.advisories.map(a => a.kind), ["future-kind", "phantom"]);
  assert.equal(ctx.advisory_counts.total, 2);
  assert.equal("future_kind" in ctx.advisory_counts, false);
});

test("packGapKind reads the gap off the signal's leading token", () => {
  assert.equal(S.packGapKind(null), "no signal");
  assert.equal(S.packGapKind("   "), "no signal");
  assert.equal(S.packGapKind("UNOBSERVABLE — nobody can see it"), "UNOBSERVABLE");
  assert.equal(S.packGapKind("unobservable — the same claim in lower case"), "UNOBSERVABLE");
  assert.equal(S.packGapKind("The count test — fires at one kind"), null);
  assert.equal(S.packGapKind("An UNOBSERVABLE assumption elsewhere in the sentence"), null);
});

/* The third signal form the Decision Log template fixes: the card points at a Pre-Mortem row
   and the row owns the signal. The quoted mode is matched verbatim, escapes
   undone, against the ticket's own rows. */
const PM_ROWS = [
  {mode: 'a mode that quotes "something"', likelihood: "L",
    signal: "UNOBSERVABLE — no reader can see it", implemented_at: "PENDING"},
  {mode: "a plain mode", likelihood: "M",
    signal: "the count — fires at one", implemented_at: "—"},
  {mode: "a mode whose signal cell is blank", likelihood: "L", signal: "", implemented_at: "PENDING"}];

test("a pointer-form signal resolves to the Pre-Mortem row that owns it", () => {
  assert.equal(S.packGapKind('\u2192 Pre-Mortem: "a mode that quotes \\"something\\""', PM_ROWS),
    "UNOBSERVABLE");
  assert.equal(S.packGapKind('\u2192 Pre-Mortem: "a plain mode"', PM_ROWS), null);
  assert.equal(S.packGapKind('\u2192 Pre-Mortem: "a mode whose signal cell is blank"', PM_ROWS),
    "no signal");
});

test("a signal that is only a dash reads as no signal, on the card or through its row", () => {
  const rows = [{mode: "a dashed row", likelihood: "L", signal: "—", implemented_at: "PENDING"},
    {mode: "a loud row", likelihood: "M", signal: "the count — fires at one", implemented_at: "—"}];
  // The record's own no-value marker, in every dash a reader would take for it.
  for (const bare of ["—", "  —  ", "–", "-", "——"])
    assert.equal(S.packGapKind(bare, rows), "no signal", JSON.stringify(bare));
  // A pointer makes the row's cell the entry's one signal of record.
  assert.equal(S.packGapKind('→ Pre-Mortem: "a dashed row"', rows), "no signal");
  assert.equal(S.packGapKind('→ Pre-Mortem: "a loud row"', rows), null);
  // A dash inside a stated observable is not the marker.
  assert.equal(S.packGapKind("the count — fires at one", rows), null);
});

test("an open card writing the dash reaches the gap list, directly and by pointer", () => {
  const B = require("../../src/lib/adp-index-builder-lib.ts");
  const log = ["# T", "", "## Pre-Mortem Report", "",
    "| Failure mode | Likelihood | Monitoring signal | Implemented at |", "|---|---|---|---|",
    "| a dashed row | L | — | PENDING |", "",
    "## Decision Log", "",
    "### [DL-001] the card writes the dash", "- **Decision:** x", "- **Confidence:** HIGH",
    "- **Monitoring signal:** —", "- **Status:** OPEN", "",
    "### [DL-002] the card points at a dashed row", "- **Decision:** y", "- **Confidence:** HIGH",
    '- **Monitoring signal:** → Pre-Mortem: "a dashed row"', "- **Status:** OPEN", "",
    "### [DL-003] the card states no field at all", "- **Decision:** z", "- **Confidence:** LOW",
    "- **Status:** OPEN", ""].join("\n");
  const one = B.buildIndex([{path: "20260901-DSH1-dashes/audit-log.md", text: log}],
    {project: "p", generated: "2026-11-20", source: "snapshot"});
  // The dash card carries a signal key, so the index reports what the card
  // says and the context is what reads the marker.
  assert.equal(one.tickets[0].decisions[0].signal, "—");
  const ctx = S.packContext(one, null, "2026-11-20");
  assert.deepEqual(ctx.instrumentation_gaps.map(g => [g.id, g.gap]),
    [["DL-001", "no signal"], ["DL-002", "no signal"], ["DL-003", "no signal"]]);
  assert.deepEqual(ctx.gap_counts, {missing: 3, unobservable: 0, dangling: 0, total: 3, open: 3});
});

test("a pointer naming no row of the ticket is its own kind of gap", () => {
  assert.equal(S.packGapKind('\u2192 Pre-Mortem: "a mode nobody wrote"', PM_ROWS), "dangling pointer");
  assert.equal(S.packGapKind("\u2192 Pre-Mortem: no quoted mode at all", PM_ROWS), "dangling pointer");
  // A ticket with no Pre-Mortem table can resolve nothing.
  assert.equal(S.packGapKind('\u2192 Pre-Mortem: "a plain mode"'), "dangling pointer");
  assert.equal(S.packGapKind('\u2192 Pre-Mortem: "a plain mode"', []), "dangling pointer");
  // A row whose own cell points onward ends the chain instead of looping.
  assert.equal(S.packGapKind('\u2192 Pre-Mortem: "loops"',
    [{mode: "loops", signal: '\u2192 Pre-Mortem: "loops"'}]), "dangling pointer");
});

test("the gap list is the ledger's open rows whose card names no observable", () => {
  const ctx = S.packContext(idx, null, idx.generated);
  assert.deepEqual(ctx.instrumentation_gaps.map(g => [g.tid, g.id, g.gap]), [
    ["FX001", "DL-002", "no signal"],
    ["FX004", "DL-002", "UNOBSERVABLE"]]);
  assert.deepEqual(ctx.gap_counts, {missing: 1, unobservable: 1, dangling: 0, total: 2, open: 3});
});

test("the gap list resolves each card's pointer against that card's own ticket", () => {
  const B = require("../../src/lib/adp-index-builder-lib.ts");
  const QUIET = "UNOBSERVABLE — no observable exists";
  const LOUD = "the count — fires at one";
  /* Two tickets, and a mode each one alone carries. A pointer resolved
     corpus-wide would find the other ticket's row, so a card pointing at the
     other ticket's mode must read as dangling and the shared mode must read
     each ticket's own cell. */
  const log = (own, other, shared) => ["# T", "", "## Pre-Mortem Report", "",
    "| Failure mode | Likelihood | Monitoring signal | Implemented at |", "|---|---|---|---|",
    "| the shared mode | M | " + shared + " | PENDING |",
    "| " + own + " | L | " + QUIET + " | PENDING |", "",
    "## Decision Log", "",
    "### [DL-001] points at the shared mode", "- **Decision:** x", "- **Confidence:** HIGH",
    '- **Monitoring signal:** → Pre-Mortem: "the shared mode"', "- **Status:** OPEN", "",
    "### [DL-002] points at the other ticket's mode", "- **Decision:** y", "- **Confidence:** LOW",
    '- **Monitoring signal:** → Pre-Mortem: "' + other + '"', "- **Status:** OPEN", ""].join("\n");
  const two = B.buildIndex([
    {path: "20260901-PTR1-first/audit-log.md", text: log("only in A", "only in B", QUIET)},
    {path: "20260902-PTR2-second/audit-log.md", text: log("only in B", "only in A", LOUD)}],
    {project: "p", generated: "2026-11-20", source: "snapshot"});
  const ctx = S.packContext(two, null, "2026-11-20");
  /* A's shared row declares UNOBSERVABLE and B's names an observable, so the
     same pointer text reads differently per ticket. Each DL-002 points at a
     mode its own ticket does not carry. */
  assert.deepEqual(ctx.instrumentation_gaps.map(g => [g.tid, g.id, g.gap]), [
    ["PTR1", "DL-001", "UNOBSERVABLE"],
    ["PTR1", "DL-002", "dangling pointer"],
    ["PTR2", "DL-002", "dangling pointer"]]);
  assert.deepEqual(ctx.gap_counts, {missing: 0, unobservable: 1, dangling: 2, total: 3, open: 4});
});

test("a recorded ruling settles a card before the gap list sees it", () => {
  const B = require("../../src/lib/adp-index-builder-lib.ts");
  const log = ["# T", "", "## Decision Log", "",
    "### [DL-001] unruled and unsignalled", "- **Decision:** x", "- **Confidence:** HIGH",
    "- **Status:** OPEN", "",
    "### [DL-002] ruled on the record, still OPEN on its card", "- **Decision:** y",
    "- **Confidence:** HIGH", "- **Status:** OPEN", "",
    "## Obligation Ticket List", "",
    "| Ticket ID | Decision Log ref | Assumption to validate | Priority | Exit condition | Observation window |",
    "|---|---|---|---|---|---|",
    "| OT-GAP1-1 | DL-001 | it holds | HIGH | done → VALIDATED | 2026-12-01 |", "",
    "- **DL-002 CLOSED 2026-11-02 → VALIDATED.** Quiet through the window.", ""].join("\n");
  const one = B.buildIndex([{path: "20260901-GAP1-gaps/audit-log.md", text: log}],
    {project: "p", generated: "2026-11-20", source: "snapshot"});
  const ctx = S.packContext(one, null, "2026-11-20");
  assert.deepEqual(ctx.instrumentation_gaps.map(g => g.id), ["DL-001"]);
  assert.deepEqual(ctx.gap_counts, {missing: 1, unobservable: 0, dangling: 0, total: 1, open: 1});
});

// A log on the current templates and a log on the older ones hold the same
// facts, so every reader has to file them the same way.
test("a log in the current spellings reads the same as one in the older spellings", () => {
  const B = require("../../src/lib/adp-index-builder-lib.ts");
  const D = require("../../src/lib/adp-derive-lib.ts");
  const read = (level, bases, ticketId) => {
    const card = (n, basis) => [`### [DL-00${n}] entry ${n}`, "- **Decision:** x", `- **Confidence:** ${level}`,
      `- **Confidence basis:** ${basis} — why`, "- **Status:** OPEN", ""];
    const log = ["# T", "", "## Decision Log", "", ...bases.flatMap((b, i) => card(i + 1, b)), "## Obligation Ticket List", "",
      `| ${ticketId} | Decision Log ref | Assumption to validate | Priority | Exit condition | Observation window |`,
      "|---|---|---|---|---|---|", `| OT-NEW1-1 | DL-001 | it holds | ${level} | done → VALIDATED | 2026-12-01 |`, ""].join("\n");
    const one = B.buildIndex([{path: "20260901-NEW1-names/audit-log.md", text: log}], {project: "p", generated: "2026-11-20", source: "snapshot"});
    const ctx = S.packContext(one, null, "2026-11-20");
    return {counts: ctx.basis_counts, watches: one.tickets[0].watches.map(w => [w.wid, w.due]),
      buckets: D.calibrationModel(one.tickets, "2026-11-20").buckets.map(b => [b.kind, b.total])};
  };
  const now = read("MED", ["DIRECT-EVIDENCE", "INFERENCE-FROM-CONVENTION", "DEVELOPER-ASSERTION"], "Ticket id");
  assert.deepEqual(now.counts, {direct: 1, inference: 1, assertion: 1, other: 0, none: 0});
  assert.deepEqual(now.watches, [["OT-NEW1-1", "2026-12-01"]]);
  assert.deepEqual(now.buckets, [["high", 0], ["medium", 3], ["low", 0]]);
  assert.deepEqual(now, read("MEDIUM", ["DIRECT EVIDENCE", "INFERENCE FROM CONVENTION", "DEVELOPER ASSERTION"], "Ticket ID"));
});

test("the pre-mortem lists split by the anchor cell, each row reaching the list its cell names", () => {
  const ctx = S.packContext(idx, null, idx.generated);
  assert.deepEqual(ctx.pending_mitigations.map(r => [r.tid, r.likelihood, r.implemented_at]),
    [["FX004", "M", "PENDING"]]);
  assert.deepEqual(ctx.rebuttals.map(r => [r.tid, r.likelihood, r.implemented_at]),
    [["FX004", "L", "—"]]);
  // An anchored row is the one claim a person can settle, so the third list
  // carries it with the anchor exactly as its author wrote it.
  assert.deepEqual(ctx.anchored_mitigations.map(r => [r.tid, r.implemented_at]),
    [["FX004", "`renderViewerGolden`"]]);
  assert.deepEqual(ticket("FX004").premortem.map(r => r.implemented_at),
    ["`renderViewerGolden`", "PENDING", "—"]);
});

test("every Pre-Mortem row on record reaches exactly one of the three lists", () => {
  const ctx = S.packContext(idx, null, idx.generated);
  const rows = idx.tickets.flatMap(t => t.premortem || []);
  const listed = [ctx.pending_mitigations, ctx.rebuttals, ctx.anchored_mitigations];
  assert.equal(listed.reduce((n, l) => n + l.length, 0), rows.length);
  // A blank anchor cell would reach none of them, which DL-003 states and
  // OT-MC004-3 watches; the fixture corpus carries no such row.
  assert.equal(rows.some(r => !r.implemented_at), false);
});

test("tickets in review list their PR, open entries, and live watches; the fixtures have none", () => {
  assert.deepEqual(S.packContext(idx, null, idx.generated).in_review, []);
  const B = require("../../src/lib/adp-index-builder-lib.ts");
  const log = ["---", "state: in-review", 'pr: "#9"', "---", "# T", "", "## Decision Log", "",
    "### [DL-001] a", "- **Decision:** x", "- **Confidence:** HIGH", "- **Status:** OPEN", "",
    "### [DL-002] b", "- **Decision:** y", "- **Confidence:** LOW", "- **Status:** VALIDATED", "",
    "## Obligation Ticket List", "",
    "| Ticket ID | Decision Log ref | Assumption to validate | Priority | Exit condition | Observation window |",
    "|---|---|---|---|---|---|",
    "| OT-RV1-1 | DL-001 | it holds | HIGH | done → VALIDATED | 2026-12-01 |",
    "| OT-RV1-2 | DL-001 | it held | LOW | done → VALIDATED | 2026-11-01 |", "",
    "- **OT-RV1-2 CLOSED 2026-11-02 → VALIDATED.** Quiet.", ""].join("\n");
  const one = B.buildIndex([{path: "20260901-RV1-review/audit-log.md", text: log}],
    {project: "p", generated: "2026-11-20", source: "snapshot"});
  assert.deepEqual(S.packContext(one, null, "2026-11-20").in_review,
    [{id: "RV1", dir: "20260901-RV1-review", pr: "#9", open_count: 1, live_count: 1}]);
});

// ---- the shipped packs ----

test("every shipped pack carries a versioned banner naming its own file, and an end line", () => {
  for (const file of R.packFiles()){
    const lines = fs.readFileSync(path.join(R.PACKS_DIR, file), "utf8").split("\n");
    const name = file.replace(/\.pack\.md$/, "");
    assert.equal(lines[0], `=== ADP PACK ${name}/v1 · {{index.generated}} ===`, file);
    assert.equal(lines[lines.length - 2], "=== END PACK ===", file);
    assert.equal(lines[lines.length - 1], "", file + " ends with a newline");
  }
});

test("the bootstrap pack states the record's watch convention, not the mockup's", () => {
  const text = fs.readFileSync(path.join(R.PACKS_DIR, "bootstrap-project.pack.md"), "utf8");
  assert.match(text, /anchored to an\s+event/);
  assert.match(text, /relative window/);
  assert.match(text, /RE-ANCHORED/);
  assert.match(text, /CLOSED/);
  assert.doesNotMatch(text, /ABSOLUTE due date/);
});

test("the shipped packs use only slots the context provides", () => {
  const ctx = S.packContext(idx, ticket("FX004"), idx.generated, fx.advisories);
  const known = new Set(Object.keys(ctx));
  const watchKeys = ["tid", "wid", "what", "due", "state"];
  const entryKeys = ["tid", "id", "title", "confidence"];
  const rowKeys = {open_decisions: ["id", "title", "confidence", "created", "watch"],
    watches: ["wid", "what", "dl", "due", "state"],
    overdue: watchKeys, soon: watchKeys, unanchored: watchKeys, live_watches: watchKeys, calendar: watchKeys,
    unwatched: entryKeys, basis_direct: entryKeys, basis_inference: entryKeys,
    basis_assertion: entryKeys, basis_other: entryKeys, basis_none: entryKeys,
    open_by_age: entryKeys.concat("age", "watch"),
    in_review: ["id", "dir", "pr", "open_count", "live_count"],
    advisories: ["kind", "tid", "id", "detail"],
    instrumentation_gaps: entryKeys.concat("gap"),
    pending_mitigations: ["tid", "mode", "likelihood", "implemented_at"],
    rebuttals: ["tid", "mode", "likelihood", "implemented_at"],
    anchored_mitigations: ["tid", "mode", "likelihood", "implemented_at"]};
  for (const file of R.packFiles()){
    const tpl = fs.readFileSync(path.join(R.PACKS_DIR, file), "utf8");
    // Every opener goes on the stack and every closer pops one, so a value
    // section inside a list never pops the list; only list names resolve keys.
    const inside = [];
    for (const slot of tpl.match(/\{\{[#^/]?[\w.]+\}\}/g) || []){
      const kind = slot[2], p = slot.replace(/^\{\{[#^/]?/, "").replace(/\}\}$/, "");
      if (kind === "/"){ inside.pop(); continue; }
      const head = p.split(".")[0];
      const ok = known.has(head) || inside.some(list => (rowKeys[list] || []).includes(head));
      assert.equal(ok, true, `${file}: ${slot} names nothing the context carries`);
      if (kind === "#" || kind === "^") inside.push(p);
    }
  }
});

// ---- the goldens ----

test("every shipped pack fills to its golden byte for byte, and no golden is stale", () => {
  const packs = R.packFiles();
  assert.ok(packs.length >= 4, "the four packs ship");
  for (const file of packs){
    const got = R.fillFixturePack(file, fx);
    const want = fs.readFileSync(R.goldenPath(file), "utf8");
    assert.equal(got, want, file + " differs from its golden; regenerate deliberately");
  }
  const goldens = fs.readdirSync(path.dirname(R.goldenPath("x.pack.md")))
    .filter(f => f.endsWith("." + R.TICKET + ".txt")).sort();
  assert.deepEqual(goldens, packs.map(f => path.basename(R.goldenPath(f))).sort());
});

test("the fill is a pure function of the index and the pack: same index in, same bytes out", () => {
  const files = R.readCorpus(R.CORPUS);
  const again = R.buildFixtureCorpus(files.slice().reverse());
  for (const file of R.packFiles())
    assert.equal(R.fillFixturePack(file, again), R.fillFixturePack(file, fx), file);
});
