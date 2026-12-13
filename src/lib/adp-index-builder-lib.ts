/* adp-index-builder-lib.ts — the adp-index/1 producer. buildIndex derives an
   index document from (path, text) pairs and nothing else: no filesystem, no
   clock, no git state. Splitting and title matching come from adp-parser-lib,
   grammars and vocabularies from adp-index-lib, so the contract keeps one
   owner per rule. */
import * as P from "./adp-parser-lib.ts";
import * as I from "./adp-index-lib.ts";



/* Ticket identity comes from the directory name. The new convention splits
   on "-" into date, id, slug. A legacy name gives up its date and collapses
   the id pair, so AV-001 becomes AV001. A name matching neither form keeps
   everything in the slug, and deep links fall back to the dir. */
function parseDirName(dir: string): {id: string | null, date: string | null, slug: string}{
  let m = dir.match(/^(\d{4})(\d{2})(\d{2})-([A-Za-z]+\d+)-(.+)$/);
  if (m){
    const date = m[1] + "-" + m[2] + "-" + m[3];
    if (I.isDate(date)) return {id: m[4], date: date, slug: m[5]};
  }
  m = dir.match(/^([A-Za-z]+)-(\d+)-(.+)$/);
  if (m) return {id: m[1] + m[2], date: null, slug: m[3]};
  return {id: null, date: null, slug: dir};
}

// Citations live in prose and code spans. A fenced block is quoted material,
// so the harvest scans never see it.
function withoutFences(text: string): string{
  const out: string[] = [];
  let fence = false;
  for (const line of String(text).split("\n")){
    if (/^\s*```/.test(line)){ fence = !fence; continue; }
    if (!fence) out.push(line);
  }
  return out.join("\n");
}

function firstDate(text: string): string | null{
  const re = /\d{4}-\d{2}-\d{2}/g;
  let m;
  while ((m = re.exec(String(text)))){
    if (I.isDate(m[0])) return m[0];
  }
  return null;
}

/* One candidate scan feeds both refs and dl lists. The DL grammar throws
   away placeholder tails like DL-XXX, so template text never becomes a
   citation. First appearance fixes the order. */
function harvestTokens(text: string, dlOnly: boolean): string[]{
  const re = /\b(?:DL|OT)-[A-Za-z0-9-]+/g;
  const out: string[] = [];
  const seen: Set<string> = new Set();
  let m;
  while ((m = re.exec(text))){
    const tok = m[0];
    const isDL = tok.slice(0, 3) === "DL-";
    if (isDL ? !I.RE_DL.test(tok) : (dlOnly || !I.RE_OT.test(tok))) continue;
    if (seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
  }
  return out;
}

// The declared block holds three scalars. A strict line grammar reads them,
// because a YAML parser would accept shapes the contract never defined.
function parseFrontScalars(front: string): Record<string, string>{
  const out: Record<string, string> = {};
  for (const line of String(front).split("\n")){
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    const q = v.match(/^"(.*)"$/) || v.match(/^'(.*)'$/);
    if (q) v = q[1];
    out[m[1]] = v;
  }
  return out;
}

/* Decisions harvest from every section of the log in document order. The
   first card wins a repeated id, so an amendment that restates a card never
   forks the ledger. A head whose bracket is not a real DL id is template
   text and harvests nothing. */
/* Unknown keys serialize after the core keys in ascending order (IDX-002),
   so every additive key an object carries is re-emitted in one sorted pass
   rather than inserted at a slot the caller has to know. The caller names
   the keys it is adding, and the keys already on the object join them. */
function placeAdditive(obj: Record<string, unknown>, core: readonly string[], add: Record<string, unknown>): void{
  const all = Object.assign({}, add);
  for (const k of Object.keys(obj)){
    if (core.includes(k)) continue;
    all[k] = obj[k];
    delete obj[k];
  }
  for (const k of Object.keys(all).sort()) obj[k] = all[k];
}

/* The phase each card in one section names in its Created field, in card
   order. Created is free text, so we take only a "Phase N" it states. A card
   dated by a review round, or with no phase at all, gives null. */
function cardPhases(sec: P.Section): {id: string, phase: number | null}[]{
  const out: {id: string, phase: number | null}[] = [];
  for (const entry of P.parseDLEntries(sec.body.join("\n")).entries){
    const hm = entry.head.match(/^\[([^\]]+)\]/);
    if (!hm || !I.RE_DL.test(hm[1].trim())) continue;
    let phase: number | null = null;
    for (const f of P.parseDLFields(P.dlSplitBody(entry.lines).fieldLines)){
      const m = f.label.toLowerCase() === "created" ? f.value.match(/\bPhase\s+(\d+)/i) : null;
      if (m) phase = Number(m[1]);
    }
    out.push({id: hm[1].trim(), phase: phase});
  }
  return out;
}

function harvestDecisions(secs: readonly P.Section[]): I.Decision[]{
  const decisions: I.Decision[] = [];
  const ids: Set<string> = new Set();
  for (const sec of secs){
    const body = sec.body.join("\n");
    for (const entry of P.parseDLEntries(body).entries){
      const hm = entry.head.match(/^\[([^\]]+)\]\s*([\s\S]*)$/);
      if (!hm) continue;
      const id = hm[1].trim();
      if (!I.RE_DL.test(id) || ids.has(id)) continue;
      ids.add(id);
      let confidence = "", basis = "", status = "", created = "", supersedes = "", signal = "";
      for (const f of P.parseDLFields(P.dlSplitBody(entry.lines).fieldLines)){
        const k = f.label.toLowerCase();
        if (k === "confidence") confidence = f.value;
        else if (k === "confidence basis") basis = f.value;
        else if (k === "status") status = f.value;
        else if (k === "created") created = f.value;
        else if (k === "supersedes") supersedes = f.value;
        else if (k === "monitoring signal") signal = f.value;
      }
      const dec = {
        id: id,
        // A headless card still needs an address in the ledger, so the id
        // stands in when the title text is empty.
        title: hm[2].trim() || id,
        confidence: confidence,
        basis: basis.trim() ? basis.trim() : null,
        status: status,
        created: firstDate(created)
      };
      /* An additive optional key appears only when the card fills it:
         supersedes when its field names at least one real decision id,
         signal when the card states a monitoring signal at all. The value
         is the folded field line verbatim, so a wrapped signal reads as
         one line and the index never parses the observable out of it. */
      const sup = harvestTokens(supersedes, true);
      const add: Pick<I.Decision, "signal" | "supersedes"> = {};
      if (signal.trim()) add.signal = signal.trim();
      if (sup.length) add.supersedes = sup;
      placeAdditive(dec, I.KEY_ORDER.decision, add);
      decisions.push(dec);
    }
  }
  return decisions;
}

/* Watches harvest from every table whose header opens with "Ticket id", in
   any letter case, wherever the table sits. Columns resolve by header name,
   so a foreign corpus can reorder them. The due date is the first real
   calendar date in the window text. A window with no date stays unanchored, because a
   guessed date on a watchboard is worse than a flagged one. Alongside the
   rows we report which section holds the first watch table, because that
   section opens the ledger zone. */
function harvestWatches(secs: readonly P.Section[]): WatchHarvest{
  const watches: I.Watch[] = [];
  const wids: Set<string> = new Set();
  const dashedExits: Map<string, string> = new Map();
  let from = secs.length;
  secs.forEach((sec, si) => {
    const lines = sec.body;
    let i = 0;
    let fence = false;
    while (i < lines.length){
      if (/^\s*```/.test(lines[i])){ fence = !fence; i++; continue; }
      if (fence || !P.isTableStart(lines, i)){ i++; continue; }
      const rows: string[] = [];
      while (i < lines.length && lines[i].indexOf("|") > -1 && !/^\s*$/.test(lines[i])){
        rows.push(lines[i]);
        i++;
      }
      const header = P.splitRow(rows[0]);
      const widCol = header.findIndex(h => /^ticket id$/i.test(h));
      if (widCol === -1) continue;
      if (si < from) from = si;
      const dlCol = header.findIndex(h => /decision log/i.test(h));
      const whatCol = header.findIndex(h => /assumption/i.test(h));
      const winCol = header.findIndex(h => /window/i.test(h));
      const exitCol = header.findIndex(h => /exit/i.test(h));
      for (const r of rows.slice(2)){
        const cells = P.splitRow(r);
        let wid = (cells[widCol] || "").trim();
        const bt = wid.match(/^`(.+)`$/);
        if (bt) wid = bt[1].trim();
        // The templates write — for "no value", so a dash-only id cell is
        // an empty row, not a watch.
        if (!wid || wid === "—" || wids.has(wid)) continue;
        wids.add(wid);
        const rawWin = winCol === -1 ? "" : (cells[winCol] || "").trim();
        const win = rawWin && rawWin !== "—" ? rawWin : null;
        const due = win ? firstDate(win) : null;
        // A dash window gives us no date, so we keep the row's exit condition
        // for the lint. It stays off the watch object, because that object is
        // what the index serializes.
        if (rawWin === "—") dashedExits.set(wid, exitCol === -1 ? "" : (cells[exitCol] || "").trim());
        watches.push({
          wid: wid,
          dl: harvestTokens(dlCol === -1 ? "" : (cells[dlCol] || ""), true),
          what: whatCol === -1 ? "" : (cells[whatCol] || "").trim(),
          due: due,
          anchored: due !== null,
          window: win
        });
      }
    }
  });
  return {watches: watches, from: from, dashedExits: dashedExits};
}

/* Pre-Mortem rows harvest from every table whose header names both a
   failure mode column and an Implemented at column, wherever the table
   sits, in document order. Columns resolve by header name, the rule
   watches already live under, and both columns must be found: a foreign
   log that renames one harvests nothing rather than a wrong cell. Every
   row with a failure mode is a record, whatever its anchor cell says. The
   dash marks a rebuttal and PENDING marks promised work, and both are
   values a reader has to see, so the index carries the cell verbatim and
   a consumer decides which rows it wants. An unfilled cell carries the
   empty string, because the record really does hold rows whose author
   named a failure mode and never answered it. The row's Monitoring signal
   cell rides along, because a Decision Log card may point at this row
   instead of stating a signal of its own, and then the row's cell is the
   only signal on record for that entry. */
function harvestPremortem(secs: readonly P.Section[]): I.PremortemRow[]{
  const rows: I.PremortemRow[] = [];
  for (const sec of secs){
    const lines = sec.body;
    let i = 0;
    let fence = false;
    while (i < lines.length){
      if (/^\s*```/.test(lines[i])){ fence = !fence; i++; continue; }
      if (fence || !P.isTableStart(lines, i)){ i++; continue; }
      const table: string[] = [];
      while (i < lines.length && lines[i].indexOf("|") > -1 && !/^\s*$/.test(lines[i])){
        table.push(lines[i]);
        i++;
      }
      const header = P.splitRow(table[0]);
      const modeCol = header.findIndex(h => /failure mode/i.test(h));
      const atCol = header.findIndex(h => /implemented at/i.test(h));
      if (modeCol === -1 || atCol === -1) continue;
      const likeCol = header.findIndex(h => /likelihood/i.test(h));
      const sigCol = header.findIndex(h => /monitoring signal/i.test(h));
      for (const r of table.slice(2)){
        const cells = P.splitRow(r);
        const mode = (cells[modeCol] || "").trim();
        // An empty failure mode cell is an empty row, not a record.
        if (!mode) continue;
        rows.push({
          mode: mode,
          likelihood: likeCol === -1 ? "" : (cells[likeCol] || "").trim(),
          signal: sigCol === -1 ? "" : (cells[sigCol] || "").trim(),
          implemented_at: (cells[atCol] || "").trim()
        });
      }
    }
  }
  return rows;
}

/* The closure ledger: one line closes or re-anchors an obligation ticket,
   or rules a Decision Log entry. Both value slots share the contract's one
   token charset, and isDate alone decides which tokens are dates, so no
   date can pass in one slot and fail in another. The date after the verb
   is the one thing the corpus's legacy closure prose never wrote, so old
   logs harvest nothing and stay byte-identical. A line missing any part of
   the form is prose. */
const RE_LEDGER = new RegExp(
  "^\\s*(?:[-*]\\s+)?(?:\\*\\*)?((?:OT|DL)-" + I.LEDGER_TOKEN + ")" +
  "\\s+(CLOSED|RE-ANCHORED)\\s+(" + I.LEDGER_TOKEN + ")\\s+→\\s+(" + I.LEDGER_TOKEN + ")");

/* First occurrence wins for every record kind, the same resolution every
   repeated id in the contract gets. A wrong ruling is corrected by fixing
   its line in place, never by appending a contradiction. The contract's id
   grammars route each record, so a malformed id harvests nothing. Losing
   second records are collected rather than dropped, so the lint can report
   each contradiction the harvest refuses. Each record kind has its own
   zone start: watch records from the first watch table, rulings from the
   first phase-5 section, because cards exist before any ticket list does. */
function harvestLedger(secs: readonly P.Section[], watchFrom: number, rulingFrom: number): Ledger{
  const closures: Map<string, I.Closure> = new Map();
  const anchors: Map<string, string> = new Map();
  const rulings: Map<string, I.Closure> = new Map();
  const contradictions: string[] = [];
  // Anchors that land after their watch's closure. An anchor written before
  // the closure dated a live watch, so the lint leaves it alone.
  const lateAnchors: Set<string> = new Set();
  secs.forEach((sec, si) => {
    if (si < watchFrom && si < rulingFrom) return;
    for (const line of withoutFences(sec.body.join("\n")).split("\n")){
      const m = line.match(RE_LEDGER);
      if (!m || !I.isDate(m[3])) continue;
      const id = m[1];
      if (I.RE_DL.test(id)){
        if (si < rulingFrom) continue;
        // A decision only closes; a re-anchor has no meaning for a card.
        if (m[2] === "CLOSED"){
          if (!rulings.has(id)) rulings.set(id, {closed: m[3], outcome: m[4]});
          else contradictions.push(id);
        }
      } else if (I.RE_OT.test(id)){
        if (si < watchFrom) continue;
        if (m[2] === "CLOSED"){
          if (!closures.has(id)) closures.set(id, {closed: m[3], outcome: m[4]});
          else contradictions.push(id);
        } else if (I.isDate(m[4])){
          if (!anchors.has(id)){
            anchors.set(id, m[4]);
            if (closures.has(id)) lateAnchors.add(id);
          } else contradictions.push(id);
        }
      }
    }
  });
  return {closures: closures, anchors: anchors, rulings: rulings, contradictions: contradictions,
    lateAnchors: lateAnchors};
}

// The section-attribution rule already owns what counts as phase 5, so the
// ruling zone asks it rather than growing a second matcher.
function dlSectionIndex(secs: readonly {title: string}[]): number{
  return secs.findIndex(sec => P.metaFor(sec.title).tag === "P5");
}

/* A run logs from Phase 3 on, so its first Decision Log heading can sit above
   the Pre-Mortem Report while the run is still at Phase 3 or 4. We say that
   implementation starts at the first Decision Log section with a Phase 4
   section above it. A Decision Log with no Phase 3 section above it is either
   a light log, which counts, or a run that logged a deferral or a skipped
   phase early, which does not. The Created phases of its cards tell the two
   apart first: Phase 1 or 2 everywhere means an early record. When no card
   names a phase, a Phase 2, 3, or 4 section below the heading marks the
   early run instead. The phase and the evidence zone both ask this one
   helper, so the board and the lint always agree on where Phase 5 begins. */
function phaseDlIndex(secs: readonly P.Section[]): number{
  const tags = secs.map(sec => P.metaFor(sec.title).tag);
  const lastEarly = Math.max(tags.lastIndexOf("P2"), tags.lastIndexOf("P3"), tags.lastIndexOf("P4"));
  let below3 = false, below4 = false;
  for (let i = 0; i < tags.length; i++){
    if (tags[i] === "P5"){
      if (below4) return i;
      if (!below3){
        const named = cardPhases(secs[i]).map(c => c.phase).filter(p => p !== null);
        if (named.length ? named.some(p => p >= 3) : i > lastEarly) return i;
      }
    }
    if (tags[i] === "P3") below3 = true;
    if (tags[i] === "P4") below4 = true;
  }
  return -1;
}

// The one place both the build and the lint compute a ticket's ledger, so
// they can never disagree about what landed.
function ledgerOf(secs: readonly P.Section[], watchFrom: number): Ledger{
  const dl = dlSectionIndex(secs);
  return harvestLedger(secs, watchFrom, dl === -1 ? watchFrom : Math.min(dl, watchFrom));
}

/* The nine artifacts map one to one onto phases 1 through 9. A phase counts
   as present only through its artifact row or its "Phase N:" row, so a
   companion heading alone never clears its phase from missing. */
const ARTIFACT_ROW = I.CANONICAL_ARTIFACTS.map(name => P.metaFor(name));
const PHASE_ROW = I.CANONICAL_ARTIFACTS.map((name, i) => P.metaFor("Phase " + (i + 1) + ":"));

function inferState(scanText: string, present: Record<number, boolean>): I.State{
  if (/\*\*Decision Log status:\*\*\s*CLOSED/.test(scanText) ||
      /^Decision Log status:\s*CLOSED/m.test(scanText)) return "closed";
  if (present[9]) return "shipped";
  if (present[7]) return "in-review";
  return "open";
}

function buildTicket(dir: string, logText: string | null | undefined): I.Ticket{
  const name = parseDirName(dir);
  let title: string | null = null, state: I.State = "open", stateSource: I.StateSource = "inferred", pr: string | null = null, merged: string | null = null;
  let phase = 0, runPhase = 0;
  const sections: I.Section[] = [], refs: I.Refs = {}, missing: string[] = [];
  let decisions: I.Decision[] = [], watches: I.Watch[] = [], premortem: I.PremortemRow[] = [];
  const present: Record<number, boolean> = {};

  if (typeof logText === "string"){
    const fm = P.splitFrontMatter(logText);
    const parsed = P.parseSections(logText);
    const keys = P.sectionKeys(parsed.secs);
    const seenRows: Set<P.SectionMeta> = new Set();
    const dlFrom = phaseDlIndex(parsed.secs);
    parsed.secs.forEach((sec, i) => {
      const row = P.metaFor(sec.title);
      let secPhase: number | null = null;
      /* The run's phase ignores a Decision Log section above the point where
         implementation starts. A repeat heading counts, because it carries
         the Phase 5 entries of a log whose first heading came early. The
         contract's phase stays the highest canonical phase below. */
      if (row.tag){
        const n = Number(row.tag.slice(1));
        if ((n !== 5 || (dlFrom !== -1 && i >= dlFrom)) && n > runPhase) runPhase = n;
      }
      // The first section matching a registry row owns it. A repeat of the
      // same row demotes to non-canonical instead of overwriting the first.
      if (row.tag && !seenRows.has(row)){
        seenRows.add(row);
        secPhase = Number(row.tag.slice(1));
        if (secPhase > phase) phase = secPhase;
        if (row === ARTIFACT_ROW[secPhase - 1] || row === PHASE_ROW[secPhase - 1]){
          present[secPhase] = true;
        }
      }
      sections.push({key: keys[i], title: sec.title, phase: secPhase, canonical: secPhase !== null});
      const toks = harvestTokens(withoutFences(sec.body.join("\n")), false);
      if (toks.length) refs[keys[i]] = toks;
    });
    decisions = harvestDecisions(parsed.secs);
    premortem = harvestPremortem(parsed.secs);
    const hw = harvestWatches(parsed.secs);
    watches = hw.watches;
    /* Watch records harvest from the section holding the first watch table
       onward, rulings from the first phase-5 section onward; a record
       above its zone is prose. Records land on their table row or card; a
       record naming an id with no row harvests nothing. The row's own
       window date is the anchor of record, so a re-anchor fills only a
       null due. A closure record freezes the row, so an anchor written
       after it applies nothing, while one written before it keeps the date
       the watch carried while live. */
    const ledger = ledgerOf(parsed.secs, hw.from);
    for (const w of watches){
      const c = ledger.closures.get(w.wid);
      const a = ledger.anchors.get(w.wid);
      if (a && !w.anchored && !ledger.lateAnchors.has(w.wid)){ w.due = a; w.anchored = true; }
      if (c){ w.closed = c.closed; w.outcome = c.outcome; }
    }
    for (const d of decisions){
      const r = ledger.rulings.get(d.id);
      // The ruling pair joins whatever additive keys the card already
      // carries, so all of them keep ascending order however many land.
      if (r) placeAdditive(d as I.Decision & Record<string, unknown>, I.KEY_ORDER.decision, {closed: r.closed, outcome: r.outcome});
    }

    const scanText = withoutFences(fm.rest);
    const h1 = scanText.match(/^#\s+(.+)$/m);
    if (h1 && h1[1].trim()) title = h1[1].trim();

    if (fm.front !== null){
      const declared = parseFrontScalars(fm.front);
      // A block whose state token is not in the vocabulary falls back to
      // inference, so a typo degrades to a labeled guess instead of an
      // invalid index.
      if (I.STATES.includes(declared.state)){
        state = declared.state as I.State;
        stateSource = "declared";
        pr = declared.pr && declared.pr.trim() ? declared.pr.trim() : null;
        merged = declared.merged && I.isDate(declared.merged.trim()) ? declared.merged.trim() : null;
      }
    }
    if (stateSource === "inferred") state = inferState(scanText, present);
  }

  for (let p = 1; p <= 9; p++){
    if (!present[p]) missing.push(I.CANONICAL_ARTIFACTS[p - 1]);
  }

  const ticket: I.Ticket = {
    id: name.id, dir: dir, slug: name.slug, date: name.date, title: title,
    state: state, state_source: stateSource, pr: pr, merged: merged, phase: phase,
    sections: sections, refs: refs, decisions: decisions, watches: watches, missing: missing
  };
  // premortem is additive and optional, so a log with no Pre-Mortem table
  // carries no key rather than an empty array.
  if (premortem.length) ticket.premortem = premortem;
  // run_phase is additive too. It appears only when the run's phase differs
  // from the contract's phase, so most tickets never carry it.
  if (runPhase !== phase) ticket.run_phase = runPhase;
  return ticket;
}

/* A ticket's text lives in its top-level audit-log.md alone. Every other
   path contributes only its directory name. We export this rule, so a seam
   that fetches text on demand asks us which paths need it instead of
   keeping a copy of the rule that could drift. */
function isLogPath(p: string): boolean{
  const path = String(p).replace(/^\.\//, "");
  const cut = path.indexOf("/");
  return cut > 0 && path.slice(cut + 1) === "audit-log.md";
}

function groupByDir(files: readonly IndexFile[]): Map<string, string | null>{
  const byDir: Map<string, string | null> = new Map();
  for (const f of (files || [])){
    if (!f || typeof f.path !== "string") continue;
    const path = f.path.replace(/^\.\//, "");
    const cut = path.indexOf("/");
    // A path with no directory segment is a corpus-root file, not a ticket.
    if (cut <= 0) continue;
    const dir = path.slice(0, cut);
    if (!byDir.has(dir)) byDir.set(dir, null);
    if (isLogPath(path) && typeof f.text === "string"){
      byDir.set(dir, f.text);
    }
  }
  return byDir;
}

/* files is an array of {path, text} with /-separated paths relative to the
   corpus root. Ticket order and every derived fact come from content, never
   from array position, so any enumeration order of the same corpus yields
   identical bytes. generated and source pass through untouched, because the
   builder never reads a clock and never knows its seam. */
function buildIndex(files: readonly IndexFile[], opts?: BuildIndexOptions): I.IndexDocument{
  opts = opts || {};
  const byDir = groupByDir(files);
  const tickets = Array.from(byDir.keys()).sort().map(dir => buildTicket(dir, byDir.get(dir)));
  return {
    schema: I.SCHEMA,
    project: opts.project === undefined ? null : opts.project,
    generated: opts.generated === undefined ? null : opts.generated,
    source: opts.source === undefined ? null : opts.source,
    tickets: tickets
  } as I.IndexDocument;
}

// The near-miss detector is looser than the record grammar on purpose: a
// known id followed by a ledger verb, anywhere in a line, reads as closure
// intent even when the rest of the form is wrong or the line sits outside
// the ledger zone. The leading group rejects a word character or hyphen
// before the id, so a prose token like PILOT-1 never reads as OT-1.
const RE_NEAR = new RegExp("(^|[^A-Za-z0-9-])((?:OT|DL)-" + I.LEDGER_TOKEN + ")\\s+(CLOSED|RE-ANCHORED)\\b", "g");

// Every PR review round on record names its PR this way in its heading.
const RE_PR = /\bPR #\d+/;

/* SKILL.md's Encoding subsection owns this rule. A log is UTF-8, and a
   control byte other than tab, newline, and carriage return is written
   escaped inside a code span, never raw, so no tool calls the log binary.
   We report a raw one by the byte offset a byte tool takes, and we count
   the bytes from code units so the browser build and the Node build agree
   without a platform encoder. */
const RE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
function byteOffset(text: string, at: number): number{
  let n = 0;
  for (let i = 0; i < at; i++){
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff){ n += 4; i++; }
    else n += 3;
  }
  return n;
}

/* The advisory channel. We keep it separate from buildIndex so the index
   stays a pure contract artifact. Each kind names a silent failure the
   harvest hides by design, and the loop that raises it says what it
   catches. Findings are {dir, id, finding}, kinds in the order the loops
   run per sorted ticket, one near-miss per id. A misplaced finding also
   carries after, the key of the section the companion should follow. A
   control-byte finding names the log in id and carries offset, the UTF-8
   byte offset of the byte. */
/* The advisory kinds this sweep reports, in the order adp-index-1.md
   documents them. Exported so a consumer that groups or counts findings
   adds a new kind here once instead of growing a second list. */
const ADVISORY_KINDS: AdvisoryKind[] = ["phantom", "contradiction", "dead-anchor", "near-miss",
  "wid-shape", "misplaced", "control-byte", "undated-window", "ad-hoc-excess", "dl-placement"];
// references/sections.md allows a run one or two ad hoc sections at most.
const AD_HOC_LIMIT = 2;

function lintCorpus(files: readonly IndexFile[]): Advisory[]{
  const findings: Advisory[] = [];
  const byDir = groupByDir(files);
  for (const dir of Array.from(byDir.keys()).sort()){
    const text = byDir.get(dir);
    if (typeof text !== "string") continue;
    const secs = P.parseSections(text).secs;
    const hw = harvestWatches(secs);
    const wids = new Set(hw.watches.map(w => w.wid));
    const ids = new Set(harvestDecisions(secs).map(d => d.id));
    const led = ledgerOf(secs, hw.from);
    const add = (id: string, finding: Exclude<AdvisoryKind, "misplaced" | "control-byte">) => findings.push({dir: dir, id: id, finding: finding});
    // A phantom is a landed record that names no row or card, so it moved nothing.
    for (const id of new Set([...led.closures.keys(), ...led.anchors.keys()])){
      if (!wids.has(id)) add(id, "phantom");
    }
    for (const id of led.rulings.keys()){
      if (!ids.has(id)) add(id, "phantom");
    }
    // A contradiction is a second record for an id that the first record already ruled.
    for (const id of new Set(led.contradictions)) add(id, "contradiction");
    const anchored = new Set(hw.watches.filter(w => w.anchored).map(w => w.wid));
    /* An anchor record aimed at a watch the row already anchors, or one
       written after the watch's closure record, cannot honestly move
       anything. The author sees that here instead of silence. */
    for (const id of led.anchors.keys()){
      if (wids.has(id) && (anchored.has(id) || led.lateAnchors.has(id))) add(id, "dead-anchor");
    }
    /* A landed record makes its id's near-misses moot, so a swept corpus
       lints clean while the old prose stays in place, append-only. */
    const near: Set<string> = new Set();
    for (const sec of secs){
      for (const line of withoutFences(sec.body.join("\n")).split("\n")){
        for (const m of line.matchAll(RE_NEAR)){
          const id = m[2];
          if (near.has(id)) continue;
          let miss = false;
          if (wids.has(id)){
            miss = m[3] === "CLOSED" ? !led.closures.has(id)
              : !(anchored.has(id) || led.anchors.has(id));
          } else if (ids.has(id)){
            miss = m[3] !== "CLOSED" || !led.rulings.has(id);
          }
          if (miss){ near.add(id); add(id, "near-miss"); }
        }
      }
    }
    // A wid-shape is a watch id the ledger grammar can never address.
    for (const w of hw.watches){
      if (!I.RE_OT.test(w.wid)) add(w.wid, "wid-shape");
    }
    /* The section order convention in references/sections.md owns this rule. Amendments,
       reviews, status notes, and ledgers follow the Obligation Ticket List,
       and evidence follows the Decision Log section where implementation
       starts, which phaseDlIndex finds. A companion ahead of its pivot
       is named with the key it should follow. A log that has no ticket
       list yet ends its chain at its last canonical section, and a log
       with no Decision Log gives evidence no zone, so we leave it alone.
       We ask
       buildTicket for the canonical flags and keys, so the first-occurrence
       rule keeps its one owner. Ad hoc sections and canonical repeats are
       not governed, so they raise nothing. A review that names no PR
       answers a phase gate during the run, so it sits where the gate was
       and the chain grows past it. Only a review that names a PR is held
       after the chain, because review starts only when the PR is ready. */
    const rows = buildTicket(dir, text).sections;
    const canon = rows.map((s, i) => s.canonical ? i : -1).filter(i => i > -1);
    if (canon.length){
      const otl = rows.findIndex(s => s.canonical && s.phase === 9);
      const chainEnd = otl === -1 ? canon[canon.length - 1] : otl;
      const dl = phaseDlIndex(secs);
      rows.forEach((s, i) => {
        if (s.canonical) return;
        const kind = P.metaFor(s.title).kind;
        if (kind === "artifact" || kind === "ad-hoc") return;
        if (kind === "review" && !RE_PR.test(s.title)) return;
        const zone = kind === "evidence" ? dl : chainEnd;
        if (zone !== -1 && i < zone) findings.push({dir: dir, id: s.key, finding: "misplaced", after: rows[zone].key});
      });
      /* A log is one run, so we count its ad hoc sections across every
         stage it holds. We classify with metaFor, the same call the section
         pills make, so the lint and the pills always agree on what is ad
         hoc. A log with no canonical section is not a run and never gets
         here. */
      const adHoc = rows.filter(s => P.metaFor(s.title).kind === "ad-hoc").length;
      if (adHoc > AD_HOC_LIMIT) add(dir + "/audit-log.md", "ad-hoc-excess");
      /* A run appends each entry at the end of the log, so an early Decision
         Log heading holds only what the run wrote before its Pre-Mortem
         Report. A card there that names Phase 5 or later was inserted above
         a section that already existed. A Phase 4 card is fine, because a
         run can log a Phase 4 decision before it writes the Pre-Mortem. */
      const tags = secs.map(sec => P.metaFor(sec.title).tag);
      const firstP4 = tags.indexOf("P4");
      tags.forEach((tag, i) => {
        if (tag !== "P5" || firstP4 === -1 || firstP4 < i) return;
        for (const c of cardPhases(secs[i])){
          if (c.phase !== null && c.phase >= 5) add(c.id, "dl-placement");
        }
      });
    }
    // A control-byte is a raw control byte, which SKILL.md's Encoding subsection rules out.
    for (const m of text.matchAll(RE_CONTROL)){
      findings.push({dir: dir, id: dir + "/audit-log.md", finding: "control-byte", offset: byteOffset(text, m.index)});
    }
    /* We read a due date from the window alone, so a dash beside a dated
       exit condition hides that date from every board. The window rule in
       references/artifacts/obligation-ticket-list.md forbids the shape. A closed row is frozen, and a landed
       re-anchor already supplied the date, so we skip both. */
    for (const [id, exit] of hw.dashedExits){
      if (led.closures.has(id) || led.anchors.has(id)) continue;
      if (firstDate(exit)) add(id, "undated-window");
    }
  }
  return findings;
}

export {ADVISORY_KINDS, buildIndex, lintCorpus, parseDirName, isLogPath, harvestTokens,
  withoutFences};
export type {IndexFile, BuildIndexOptions, AdvisoryKind, Advisory};

interface IndexFile {path: string; text?: string}
interface BuildIndexOptions {project?: string | null; generated?: string | null; source?: I.Source | null}
type AdvisoryKind = "phantom" | "contradiction" | "dead-anchor" | "near-miss" | "wid-shape" | "misplaced" |
  "control-byte" | "undated-window" | "ad-hoc-excess" | "dl-placement";
type Advisory =
  | {dir: string, id: string, finding: Exclude<AdvisoryKind, "misplaced" | "control-byte">}
  | {dir: string, id: string, finding: "misplaced", after: string}
  | {dir: string, id: string, finding: "control-byte", offset: number};
type WatchHarvest = {watches: I.Watch[], from: number, dashedExits: Map<string, string>};
type Ledger = {closures: Map<string, I.Closure>, anchors: Map<string, string>, rulings: Map<string, I.Closure>,
  contradictions: string[], lateAnchors: Set<string>};
