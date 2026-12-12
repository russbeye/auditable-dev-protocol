# adp-index/1 — the corpus index contract

The mission-control shell consumes one artifact: an index document describing every ticket in an
`.adp/` corpus. This file is the contract for that document. It opens with the decision record,
then gives the normative specification as numbered rules. `src/lib/adp-index-lib.ts` enforces
the machine-checkable rules; `scripts/tests/index-contract.test.js` runs the fixture corpus
under `scripts/tests/fixtures/index/` against them.

## ADR — freezing the corpus conventions as an API

**Context.** A ticket directory holds one `audit-log.md` and one `prompt.yaml`; the nine protocol
artifacts are H2 sections of the log. The mission-control shell (MC-001) needs corpus-wide state
— watches, decisions, lifecycle — as data, and every environment must agree on it: one builder
library running under Node in the test suite and in the browser over corpus files served by
the mission control server. The index is never a stored artifact; it exists only in memory where it is
built. Nothing agreed on the shape until now; the corpus conventions existed only as habits of
the existing logs.

**Decision.** We freeze the conventions as `adp-index/1`, specified here as numbered rules with
a validator and fixtures. The index is metadata-only: it carries derived facts and verbatim
tokens, never section bodies and never rendered HTML. Consumers load a ticket's raw
`audit-log.md` through the same source seam that produced the index (the mission control
server's corpus routes today; any future seam supplies the same shape) when they need content. The index is a
pure function of (path, text) pairs, so every producer yields identical bytes for the same
corpus.

**Consequences.** Corpus edits invalidate only the index's derived facts, not embedded copies of
content. The builder can run anywhere strings exist, and the no-build-artifact rule keeps the
index in memory in every mode. The cost is a second fetch when the inspector opens a ticket, and
a spec that must be versioned with care — hence the evolution rule.

**Evolution rule.** Consumers ignore keys they do not know. A new optional field may join
`adp-index/1`. Any removal, rename, retype, or change to the meaning of an existing field bumps
the schema to `adp-index/2`. Shape is not the whole test: an additive field that changes what an
existing field means is a semantic change and bumps the major version. Because semantic drift
has no machine signal before it ships, every PR that touches this file must state the change's
evolution class (additive or major) in its PR summary, and review holds that line.

Note for the next additive key: IDX-002 makes unknown keys serialize in ascending order, so a
new optional key joins the emission at its alphabetical slot among its siblings, never simply
at the end (`closed`/`outcome` before `supersedes` is the live example). When a third optional
key lands on any object, prefer teaching the validator a known-optional list — a real
`KEY_ORDER` slot without requiredness — over relying on names that happen to sort right.

That threshold passed on 2026-10-12: a decision now carries four optional keys, `closed`,
`outcome`, `signal`, and `supersedes`. The known-optional list is still not built, because the
four names sort into the order the builder must emit and the builder no longer depends on that
coincidence: it re-emits every additive key an object carries in one sorted pass, so a name that
sorts wrong lands in ascending order anyway and trips nothing. What stays unguarded is the
reverse case — an optional key whose meaning wants a fixed, non-alphabetical slot. The next such
key builds the list.

## The index document

A JSON object. The normative key order for every object type is the order shown here, and every
key shown is required: optionality is expressed by null, never by omission. Fields added by a
later additive revision are optional until adp-index/2 makes them core. In prose below, "date"
always means the `YYYY-MM-DD` form of rule IDX-004.

```json
{
  "schema": "adp-index/1",
  "project": "auditable-dev-protocol",
  "generated": "2026-08-24",
  "source": "working-tree",
  "tickets": []
}
```

- `schema` — the literal string `adp-index/1`.
- `project` — the corpus name. Caller-supplied.
- `generated` — the build date. Caller-supplied: the builder never reads a clock.
- `source` — which seam produced the index: `working-tree` (the mission control server's corpus routes,
  live), `snapshot` (a stored corpus copy; none ships today), or `picked` (a browser directory
  selection; reserved). The token set is frozen, and an unused token stays.
- `tickets` — one entry per ticket directory, sorted ascending by `dir`. Attention ordering,
  overdue-first sorting, and every other presentation order is derived by the shell, never
  baked into the artifact.

### Ticket

```json
{
  "id": "AV014",
  "dir": "20260817-AV014-loose-list-numbering",
  "slug": "loose-list-numbering",
  "date": "2026-08-17",
  "title": "AV-014 — Loose list numbering · audit log",
  "state": "shipped",
  "state_source": "inferred",
  "pr": null,
  "merged": null,
  "phase": 9,
  "sections": [],
  "refs": {},
  "decisions": [],
  "watches": [],
  "missing": []
}
```

Identity comes from the directory name, never from the H1 (H1 titles are free-form in the real
corpus; `title` carries the H1 text verbatim when one exists, else null).

Directory-name grammar. New-convention names are `yyyymmdd-TASKID-slug` with the task-id dash
collapsed (`MC001`, not `MC-001`), so splitting on `-` is deterministic: date, id, slug. Legacy
names fall back to a leading `LETTERS-DIGITS` pair as the id (collapsed into `id`, for example
`AV-001` → `AV001`) with the remainder as slug and a null date. A directory matching neither
form indexes with null `id`, null `date`, and the whole name as `slug`. Deep links address
tickets by `id`, falling back to `dir` when `id` is null.

Lifecycle. `state` is one of `open`, `in-review`, `shipped`, `closed`. The declared mechanism is
YAML front matter at the top of `audit-log.md` (rule IDX-032); a log without it gets its state
inferred, and the index labels which happened via `state_source: "declared" | "inferred"`.
Inference is a fixed ladder: `closed` when the log carries a `Decision Log status: CLOSED`
line, else `shipped` when an Obligation Tickets section is present, else `in-review` when a
PR Summary is present, else `open`. `pr` carries the pull-request reference verbatim; `merged`
is the absolute merge date when one is known. Only the declared block fills them: an inferred
ticket always carries null `pr` and `merged`.

`phase` is the highest canonical phase with a section present in the log, 1 through 9, or 0 for
a ticket with no attributable sections (a prompt-only ticket is a valid ticket).

Additive since 2026-12-05: an optional `run_phase` key, the phase the run is in, 0 through 9,
trailing the core keys per the unknown-key rule and present only when it differs from `phase`.
A run can open its Decision Log at Phase 3, above its Pre-Mortem Report, so `phase` reads 5 while
the run is still at Phase 3 or 4. `run_phase` counts every section that carries a phase tag,
repeats included, except a Decision Log section above the point where implementation starts.
`references/sections.md` states that point. A consumer that shows or opens the run's current
phase reads `run_phase` first and `phase` when the key is absent. This key is additive: `phase`
keeps the meaning above, and a consumer that ignores the key reads the highest canonical phase.

Additive since 2026-10-12: an optional `premortem` key, a nonempty array of the ticket's
Pre-Mortem rows in document order, trailing the core keys per the unknown-key rule and absent
from a log that writes no Pre-Mortem table. Each row holds `mode` (the failure mode cell),
`likelihood` (the likelihood cell), `signal` (the Monitoring signal cell) and `implemented_at`
(the Implemented at cell), each verbatim and each the empty string when the table omits that
column or the row leaves the cell unfilled. The source is every table whose header
names both a failure mode column and an Implemented at column, wherever the table sits; columns
resolve by header name, as watch columns do, and both must be found, so a log that renames one
harvests nothing rather than a wrong cell. A row whose failure mode cell is empty harvests
nothing. Every other row is a record, whatever its anchor cell says: `references/artifacts/pre-mortem.md` fixes
`—` as the rebuttal marker and `PENDING` as promised work, and the index reports the cell rather
than classifying it, so a consumer that wants one kind of row filters for it. The rows carry no
ticket id and map to no watch, because a Pre-Mortem table is a run-level artifact. The row's
`signal` is the failure mode's own signal, not an entry's: a Decision Log card may point at a
row rather than state a signal of its own, and then the row's cell is the only signal on record
for that entry. Resolving that pointer is a consumer's work, never the index's, so no row
carries a decision id and no decision carries a row.

### Section

```json
{ "key": "sec-decision-log", "title": "Decision Log", "phase": 5, "canonical": true }
```

`sections` lists every H2 of the log in document order. `key` is the section's stable address,
computed by adp-parser-lib's `sectionKeys` (slug of the title, with a numeric suffix on
repeats). `title` is verbatim. `phase` is the attributed protocol phase or null; `canonical` is
true exactly when `phase` is non-null. Attribution follows the alias table below. A duplicate
canonical heading demotes to non-canonical rather than overwriting the first (its `phase` is
null and its `key` carries the dedupe suffix); two headings matching the same alias row are
duplicates, whatever their exact text. Non-canonical sections pass through verbatim — they are
never filtered, renamed, or dropped. A section's kind (the companion vocabulary
`references/sections.md` defines) is a viewer-side classification that adp-parser-lib's
`metaFor` computes from `title`; it is not an index field.

The alias table. adp-parser-lib's `ART` registry is the single owner of title matching; this
spec documents it and adds one form, and no other component may grow its own matcher.

| Attributed phase | Titles that match |
|------------------|-------------------|
| 1 | Problem Statement |
| 2 | Knowledge Gap; Open Questions |
| 3 | Recommendation Brief |
| 4 | Pre-Mortem Report; Implementation Authorization |
| 5 | Decision Log |
| 6 | Test Adversary; Test Coverage Gaps |
| 7 | PR Summary; Mandatory Review Items; Residual Risk |
| 8 | Deployment Risk |
| 9 | Obligation Tickets |
| N | `Phase N: <anything>` — the numeric prefix form used by other corpora |

Matching is substring-based, so the longer heading forms the legacy corpus writes (for
example "Knowledge Gap Document") attribute to the same rows.

`missing` lists the canonical artifact names absent from the log, in canonical order: Problem
Statement, Knowledge Gap, Recommendation Brief, Pre-Mortem Report, Decision Log, Test
Adversary, PR Summary, Deployment Risk, Obligation Tickets. Companion
headings (Open Questions and kin) attribute to a phase but are never "missing" — only the nine
artifacts are.

### Refs

```json
{ "sec-pre-mortem-report": ["DL-002"], "sec-review-addendum": ["DL-002", "OT-1"] }
```

`refs` maps a section `key` to the id tokens that section's body cites, deduplicated, in first
appearance order. Every key must name a section of the same ticket. Refs are keyed by section
key, never by phase number: JSON object keys that look like integers are reordered ahead of
string keys by JavaScript engines, which silently breaks the normative key order.

An id token is `DL-` followed by digits, or `OT-` followed by letters, digits, and hyphens.
Watch ids repeat across tickets in the real corpus (`OT-1` is everywhere), so corpus-wide
identity is always the pair (`dir`, token); the index never invents qualified ids. Placeholder
tokens — `DL-XXX`, `DL-00x`, `DL-0xx`, any `DL-` form whose tail is not purely digits — are
template text, not citations, and appear nowhere in an index.

### Decision

```json
{ "id": "DL-002", "title": "Blank lines extend a list only toward a same-kind item",
  "confidence": "MEDIUM", "basis": "DIRECT EVIDENCE — …", "status": "OPEN",
  "created": "2026-08-17" }
```

One entry per `### [DL-NNN]` heading in any section of the log, in document order; the first
card wins a repeated id, and a head whose bracket is not `DL-` plus digits is template text
that harvests nothing. `id` is unique within the
ticket. `title`, `confidence`, and `status` are nonempty; `confidence` and `status` carry the
source token verbatim — the known vocabularies (HIGH/MEDIUM/LOW, fully qualified with no aliases;
OPEN/VALIDATED/INVALIDATED/UNKNOWN) exist for rendering, and an unknown token is data, not an
error. That is the open-vocabulary principle: the index reports what the log says, and the
shell marks unknown tokens instead of normalizing them. `basis` is the one-line confidence
basis or null; `created` is the entry's date or null.

Additive since 2026-12-12: MED joins the known confidence vocabulary beside MEDIUM. The skill's
templates now write MED, hyphenated basis kinds such as DIRECT-EVIDENCE, and the ticket header
`Ticket id`. Every consumer reads those forms and the older ones this document shows, with no end
date. Each token still passes through verbatim, so the index of a log already on record does not
change. The `premortem` key and the names in `missing` belong to this contract and stay as they are.

Additive since 2026-08-25: an optional `supersedes` key — a nonempty array of decision ids this
entry replaces, harvested from a `Supersedes` field on the card and emitted only when that
field names at least one real id. As an additive field it trails the core keys per the
unknown-key rule. The authoring convention behind it: an entry is never rewritten; a changed or
reversed decision is a new entry whose `Supersedes` field names its predecessor, so the chain
of choices stays traceable.

Additive since 2026-09-01: the paired optional keys `closed` and `outcome`, mirroring the
watch closure fields exactly (IDX-037 pairs them, IDX-036 holds the token). The source is the
same closure ledger the Watch section specifies, with the entry's `DL-` id in place of the
wid; only the CLOSED form applies to an entry, first occurrence wins, and a record naming an
id with no card harvests nothing. A ruling's zone opens earlier than a watch record's: it
lands from the first canonical Decision Log section onward (or the watch-table section,
whichever comes first), because cards exist before any ticket list does and a ticket
invalidated in review must be rulable on the record. The card's own `status` stays verbatim — a recorded ruling
settles an entry without editing its card, and consumers classify through the ruling when one
exists. A watch closure never settles the entries it covers; only a recorded ruling does.
When a ruled entry also carries `supersedes`, the ruling pair precedes it, keeping unknown
keys in ascending order.

Additive since 2026-10-12: an optional `signal` key — the card's `Monitoring signal` field as one
line, emitted only when the field holds a value, and trailing the core keys per the unknown-key
rule. The value is the folded field line verbatim, the rule `basis` already lives under, so a
wrapped signal reads as one space-joined line. The index never parses the observable, the
threshold, or the look-alike out of that line, and never reads the `UNOBSERVABLE` token as a
status: a consumer that classifies a signal classifies the string. The field is required only on
an OPEN entry holding an assumption, so an absent key is the normal shape for a settled entry and
is never by itself an instrumentation gap — openness is the closure ledger's reading, not the
key's.

### Watch

```json
{ "wid": "OT-1", "dl": ["DL-002"], "what": "Blank-gap continuation matches author intent",
  "due": "2026-10-17", "anchored": true, "window": "60 days after merge" }
```

One entry per row of any table whose header opens with `Ticket ID`, wherever the table sits, in
document order; the first row wins a repeated wid, and a row whose id cell is the `—` no-value
marker harvests nothing. `wid` is the ticket-local id verbatim, unique
within the ticket. `dl` is the list of Decision Log ids the row covers (the source column is
comma-separated when one ticket covers several entries). `what` is the assumption under watch.
`window` preserves the source phrasing verbatim or is null.

`anchored` is true exactly when `due` holds an absolute date. The real legacy corpus writes
relative windows ("60 days after merge") with no machine-readable merge date; those index as
`anchored: false` with a null `due` and surface as a warn state — the builder must never guess
a date. New logs record an absolute due date at creation, per the MC-001 constraints.

Additive since 2026-08-31: two optional keys, `closed` (the closure date) and `outcome` (the
disposition token, verbatim), trailing the core keys per the unknown-key rule and emitted
together exactly when the log records a closure. The source is the closure ledger, the
append-only record form `references/artifacts/obligation-ticket-list.md` documents: a line outside fences in the section
that holds the ticket's first watch table, or any section after it — a record above the ticket
list is prose. The form reads `<wid> CLOSED <date> → <token>` after an optional `-` or `*`
list bullet and an optional `**` bold marker, with the date calendar-true and free prose
allowed after the token. Every value slot shares one token charset (the exported ledger token
grammar, which IDX-036 also holds harvested outcomes to), and the calendar gate alone decides
which tokens are dates. The companion form `<wid> RE-ANCHORED <date> → <date>` gives an
unanchored watch its absolute due date (the first date is the day of the ruling, the second
the new `due`). The ledger addresses ids in the `OT-` shape and `DL-` entry ids only. First
occurrence in document order wins for every record kind; the row's own window date is the
anchor of record, so a re-anchor line fills only a null `due` and never moves an existing
anchor; a closure record freezes the row, so an anchor record written after it applies
nothing, while one written before it keeps the date the watch carried while live; a record naming a wid with no table row harvests nothing; a line
missing any part of
the form — the date especially — is prose, which is what keeps every legacy closure sentence
unharvested. The protocol's outcome vocabulary is VALIDATED, INVALIDATED, and UNKNOWN, and per
the open-vocabulary principle the index carries the token verbatim: an unknown token is data.
A closed watch stays in the index — closure is a fact on the entry, never a deletion — and the
derivations, not the index, decide that closed watches leave the due math and the attention
reasons. The builder also exports `lintCorpus`, an advisory sweep over the corpus reporting
the ledger's silent failures: a landed record naming no row or card (phantom), a losing second
record (contradiction), a landed anchor record that cannot honestly move its watch — the row
already anchors it, or a closure record above it has ended it (dead-anchor), closure intent on a known
id that never landed (near-miss), a watch id the ledger grammar cannot address
(wid-shape), and a companion section written ahead of the place the section order
convention in `references/sections.md` gives it (misplaced, carrying `after`, the key of the section it should follow; a
review section is held after the chain only when its heading names a PR in the form `PR #N`, and
one that names no PR answers a phase gate and is not governed),
a raw control byte in a log, which SKILL.md's Encoding subsection forbids (control-byte,
naming the log in `id` and carrying `offset`, the UTF-8 byte offset of the byte), and a live
watch whose window is the dash while its exit condition names a calendar date, which the window
rule in `references/artifacts/obligation-ticket-list.md` forbids (undated-window, naming the watch id; a landed re-anchor, a dated
window, or a closure keeps it quiet), and a log with more than two sections that the section registry reads as ad hoc,
past the limit of one or two per run that `references/sections.md` states (ad-hoc-excess, naming the log in `id`
as `<dir>/audit-log.md`; one log is one run, so the count covers every stage it holds, companion kinds and canonical
repeats never count, and a log with no canonical section is not a run and raises nothing),
and a Decision Log entry whose Created field names Phase 5 or later under a `## Decision Log` section
that has no Phase 4 section above it and one below it, which the placement rule in
`references/artifacts/decision-log.md` forbids (dl-placement, naming the entry id; a Phase 4 entry there
is allowed, because a run can log a Phase 4 decision before it writes the Pre-Mortem Report).
A landed record makes its id's near-misses moot, so a swept corpus lints clean
while its old prose stays in place. Advisories are not contract findings and never enter an
index document.

## Rules

Each rule is one testable sentence. The marker names its proof: `[fixture]` rules have at least
one invalid fixture named `IDX-NNN-<slug>.json` that violates exactly that rule; `[valid]`
rules are proven by a valid fixture that must pass; `[prose]` rules bind the builder or the
serializer and are exercised from stage 2 on. The contract test fails if any `[fixture]` rule
lacks a fixture.

- **IDX-001** [fixture] The document is an object whose `schema` is exactly `"adp-index/1"`.
- **IDX-002** [fixture] Every object carries all of its core keys in the normative order, and
  unknown keys follow all known keys in ascending order.
- **IDX-003** [fixture] `project` is a nonempty string.
- **IDX-004** [fixture] Every date field holds `YYYY-MM-DD` naming a real calendar date, so
  rollovers like `2026-02-30` are invalid; `generated` is such a date.
- **IDX-005** [fixture] `source` is one of `"working-tree"`, `"snapshot"`, `"picked"`.
- **IDX-006** [fixture] `tickets` is an array sorted ascending by `dir` with no duplicate
  `dir`.
- **IDX-007** [fixture] Every ticket's `dir` is a nonempty string.
- **IDX-008** [fixture] `id` is null or letters followed by digits.
- **IDX-009** [fixture] `slug`, `title`, and `pr` are each null or a nonempty string.
- **IDX-010** [fixture] `date` and `merged` are each null or a date.
- **IDX-011** [fixture] `state` is one of `"open"`, `"in-review"`, `"shipped"`, `"closed"`.
- **IDX-012** [fixture] `state_source` is `"declared"` or `"inferred"`.
- **IDX-013** [fixture] `phase` is an integer from 0 through 9.
- **IDX-014** [fixture] `sections` is an array of objects each holding `key`, `title`,
  `phase`, and `canonical`.
- **IDX-015** [fixture] Section keys are nonempty, unique within the ticket, and never wholly
  numeric.
- **IDX-016** [fixture] Every section `title` is a nonempty string.
- **IDX-017** [fixture] `canonical` is true exactly when `phase` is non-null, and a non-null
  `phase` is an integer from 1 through 9.
- **IDX-018** [fixture] Every `refs` key names a section of the same ticket.
- **IDX-019** [fixture] Every `refs` value is an array of well-formed id tokens with no
  duplicates.
- **IDX-020** [fixture] Placeholder tokens appear nowhere: not in `refs`, not as decision ids,
  not in watch `dl` lists, not in `supersedes` lists.
- **IDX-021** [fixture] Every decision `id` is `DL-` followed by digits and is unique within
  the ticket.
- **IDX-022** [fixture] Every decision's `title`, `confidence`, and `status` are nonempty
  strings; `basis` is null or nonempty; `created` is null or a date.
- **IDX-023** [valid] `confidence` and `status` are verbatim source tokens; membership in the
  known vocabularies is never a validity requirement.
- **IDX-024** [fixture] Every watch's `wid` is nonempty and unique within the ticket, and its
  `what` is nonempty.
- **IDX-025** [fixture] Every watch's `dl` is an array of `DL-`digit tokens, possibly empty.
- **IDX-026** [fixture] `anchored` is true exactly when `due` is non-null; a non-null `due` is
  a date; `window` is null or a nonempty string.
- **IDX-027** [fixture] `missing` lists only canonical artifact names, in canonical order,
  with no duplicates.
- **IDX-028** [prose] An index file serializes as `JSON.stringify(doc, null, 2)` plus a
  trailing newline.
- **IDX-029** [prose] The builder derives the index from (path, text) pairs alone — no clock,
  no filesystem metadata, no git state; `generated` and `source` are caller inputs.
- **IDX-030** [prose] Non-canonical sections pass through verbatim and are never filtered; a
  duplicate canonical heading demotes to non-canonical.
- **IDX-031** [prose] Title-to-phase attribution follows adp-parser-lib's `ART` registry plus
  the `Phase N:` prefix form; no other matcher may exist.
- **IDX-032** [prose] The declared lifecycle block is YAML front matter at the top of
  audit-log.md with keys `state`, `pr`, and `merged`; when it declares a valid state token,
  `state_source` is `"declared"`, and a block without one falls back to inference with null
  `pr` and `merged`. Corpus logs do not adopt the block until adp-parser-lib strips front
  matter before rendering, so the untouched standalone viewer never shows it as prose.
- **IDX-033** [fixture] When a decision carries a `supersedes` key, it is a nonempty array of
  `DL-`digit tokens.
- **IDX-034** [fixture] A watch carries `closed` exactly when it carries `outcome`; a present
  `closed` is a date and a present `outcome` is a nonempty string.
- **IDX-035** [valid] `outcome` is a verbatim source token; membership in the outcome
  vocabulary is never a validity requirement.
- **IDX-036** [fixture] A present `outcome` matches the ledger token grammar.
- **IDX-037** [fixture] A decision carries `closed` exactly when it carries `outcome`; a
  present `closed` is a date and a present `outcome` is a nonempty string.
- **IDX-038** [fixture] When a decision carries a `signal` key, it is a nonempty string.
- **IDX-039** [fixture] When a ticket carries a `premortem` key, it is a nonempty array of
  objects each holding `mode`, `likelihood`, `signal`, and `implemented_at`, with `mode` a
  nonempty string and the other three strings.
- **IDX-040** [prose] Lint advisories reach a consumer as a declared input to the pack context
  and nowhere else: `packContext` takes the findings `lintCorpus` returned as its fourth
  argument, and no index document carries an advisory under any key.
- **IDX-041** [fixture] When a ticket carries a `run_phase` key, it is an integer 0 through 9
  that differs from the ticket's `phase`.
