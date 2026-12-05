/* The open MC-012 watches that need a real engine. Each test names the
   ticket whose exit condition its result decides. */
import fs from "node:fs";
import path from "node:path";
import {everyScreen, expect, fixtureRoot, freePort, open, startServer, test, VIEW_SCREENS} from "./fixture.mts";
import {SCRIPTS_DIR} from "../adp-runtime.mts";

test.use({viewport: {width: 1440, height: 900}});

// A decision card folds in a real engine. The card body sets its own
// display, so jsdom, which applies no stylesheet, cannot see a fold that
// the cascade undoes. The first card of a section starts open and the rest
// start folded.
test("a decision card's head folds and unfolds its fields in the browser", async ({page, server}) => {
  await open(page, server.url + "#t=FX001&s=sec-decision-log");
  const cards = page.locator("#scrInspector .adp-dl");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0).locator(".adp-dl__body")).toBeVisible();
  await expect(cards.nth(1).locator(".adp-dl__body")).toBeHidden();
  await cards.nth(1).locator(".adp-dl__head").click();
  await expect(cards.nth(1).locator(".adp-dl__body")).toBeVisible();
  await expect(cards.nth(1).locator(".adp-dl__head")).toHaveAttribute("aria-expanded", "true");
  await cards.nth(0).locator(".adp-dl__head").click();
  await expect(cards.nth(0).locator(".adp-dl__body")).toBeHidden();
});

// A rail row carries its date and reason on lines of their own (DL-038), so
// the rail runs long. At 1290px a ticket picked from the bottom of the rail
// must still show its row on screen when the page boots on it.
test.describe("at 1290px", () => {
  test.use({viewport: {width: 1290, height: 720}});
  test("the selected ticket's rail row is on screen at boot, even at the rail's foot", async ({page, server}) => {
    await open(page, server.url);
    const keys = await page.locator("#rail a.adp-rail__item[data-key]").evaluateAll(a => a.map(x => x.getAttribute("data-key")!));
    expect(keys.length).toBeGreaterThan(3);
    const last = keys.at(-1)!;
    await open(page, server.url + "#t=" + encodeURIComponent(last));
    const row = page.locator(`#rail a.adp-rail__item[data-key="${last}"]`);
    await expect(row).toHaveAttribute("aria-current", "true");
    await expect(row).toBeInViewport();
    const seen = await row.evaluate(el => {
      let box: HTMLElement | null = el.parentElement;
      while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
      const r = el.getBoundingClientRect(), b = (box || document.documentElement).getBoundingClientRect();
      return r.top >= Math.max(b.top, 0) - 1 && r.bottom <= Math.min(b.bottom, innerHeight) + 1;
    });
    expect(seen).toBe(true);
  });
});

// A section's cards and prose fill the pane inside its padding, because the
// Prose column cap left a long card in a narrow band (DL-056).
test("a section's decision cards span the pane's content width", async ({page, server}) => {
  await open(page, server.url + "#t=FX001&s=sec-decision-log");
  // The page renders the section after boot, so we wait for its first card before we measure.
  await expect(page.locator("#scrInspector .adp-dl").first()).toBeVisible();
  const widths = await page.evaluate(() => {
    const card = document.querySelector("#scrInspector .adp-dl") as HTMLElement;
    const pane = card.closest(".doc") as HTMLElement;
    const cs = getComputedStyle(pane);
    return {card: card.getBoundingClientRect().width,
      inner: pane.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)};
  });
  expect(Math.abs(widths.card - widths.inner)).toBeLessThan(1);
});

// The old sheet's ".screen h2" outranks the system's section class, so a
// section heading must compute the system's own type in a real engine.
test("a section heading renders in the system's section type", async ({page, server}) => {
  await open(page, server.url + "#t=FX001&s=sec-decision-log");
  const type = await page.locator("#scrInspector h2.adp-section").evaluate(h => {
    const cs = getComputedStyle(h);
    return [cs.fontFamily.split(",")[0].replace(/"/g, ""), cs.fontSize, cs.lineHeight, cs.fontWeight, cs.textTransform];
  });
  expect(type).toEqual(["Space Grotesk", "20px", "28px", "600", "none"]);
});

/* Each markdown block in a log keeps a style of its own now that only the
   system's two sheets load. BX001's Test Adversary Document holds one of
   each. A quote draws its 2px rule, a code block sits on its ground, a
   numbered list shows its numbers, a table head draws its rule, and a task
   row shows its box with no Prose marker beside it. */
for (const theme of ["dark", "light"]) test(`a log's quote, code block, numbered list, table, and task row keep their styles in ${theme}`, async ({page, server}) => {
  await page.addInitScript(t => localStorage.setItem("adp-theme", t), theme);
  await open(page, server.url + "#t=BX001&s=sec-test-adversary-document");
  const prose = page.locator("#scrInspector .adp-prose", {hasText: "The blocks below"});
  await expect(prose).toBeVisible();
  const got = await prose.evaluate(root => {
    const one = (sel: string) => root.querySelector<HTMLElement>(sel)!;
    const quote = getComputedStyle(one("blockquote"));
    const pre = getComputedStyle(one("pre.adp-pre"));
    const nums = [...root.querySelectorAll<HTMLElement>("[role=list] [data-num]")];
    const th = getComputedStyle(one("table.adp-table th"));
    const task = one(".task");
    return {
      quote: quote.boxShadow, quoteText: quote.color,
      pre: pre.backgroundColor, preEdge: pre.boxShadow,
      nums: nums.map(n => [n.textContent, n.checkVisibility() && n.getBoundingClientRect().height > 0]),
      th: th.boxShadow,
      taskMarker: getComputedStyle(task, "::before").content, taskBox: Math.round((task.firstElementChild as HTMLElement).getBoundingClientRect().height),
      ground: getComputedStyle(root.closest<HTMLElement>(".doc")!).backgroundColor,
    };
  });
  expect(got.quote).toMatch(/2px 0px 0px 0px inset|inset 2px 0px 0px 0px/);
  expect(got.pre).not.toBe("rgba(0, 0, 0, 0)");
  expect(got.pre).not.toBe(got.ground);
  expect(got.preEdge).toMatch(/inset/);
  expect(got.nums).toEqual([["1", true], ["2", true]]);
  expect(got.th).toMatch(/0px -1px 0px 0px inset|inset 0px -1px 0px 0px/);
  expect(got.taskMarker).toBe("none");
  expect(got.taskBox).toBe(16);
});

/* No old rule reaches the system's text (DL-062, DL-065). We copy the ticket
   view, and each review round with its cards open, into a frame that loads
   the system's two sheets alone, and compare every element that belongs to
   the system with its copy: anything with an adp- class, anything inside
   Prose, a decision card, the prompt view, a review grid, or a numbered
   list. A difference means a rule from an old sheet reached it. */
test("no old stylesheet rule reaches the ticket view's system text", async ({page, server}) => {
  test.setTimeout(120_000);
  await open(page, server.url);
  const faults = await page.evaluate(async () => {
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
    const f = document.createElement("iframe");
    f.style.cssText = "position:fixed;left:-5000px;top:0;width:1200px;height:800px";
    f.srcdoc = '<!doctype html><html data-theme="' + (document.documentElement.getAttribute("data-theme") || "dark") + '"><head>'
      + '<link rel="stylesheet" href="adp-tokens.css"><link rel="stylesheet" href="adp-bundle.css"></head><body><div id="box" style="width:1000px"></div></body></html>';
    const loaded = new Promise(r => { f.onload = r; });
    document.body.append(f);
    await loaded;
    await wait(300);
    const PROPS = ["fontFamily", "fontSize", "lineHeight", "fontWeight", "letterSpacing", "textTransform", "color", "backgroundColor",
      "marginTop", "marginBottom", "paddingTop", "paddingBottom", "paddingLeft", "paddingRight"] as const;
    const out: string[] = [];
    let checked = 0, reviewed = 0;
    const strict = (where: string, id = "scrInspector") => {
      const root = document.getElementById(id)!;
      const box = f.contentDocument!.getElementById("box")!;
      box.replaceChildren(root.cloneNode(true));
      const a = [...root.querySelectorAll<HTMLElement>("*")], b = [...(box.firstChild as HTMLElement).querySelectorAll<HTMLElement>("*")];
      a.forEach((el, i) => {
        if (!el.checkVisibility()) return;
        if (!([...el.classList].some(c => c.startsWith("adp-")) || el.closest(".adp-prose, .adp-dl, .adp-table, [data-p], [data-rev], [role=list]"))) return;
        checked++;
        const ca = getComputedStyle(el), cb = f.contentWindow!.getComputedStyle(b[i]);
        for (const p of PROPS){
          const x = p === "fontFamily" ? ca[p].split(",")[0].replace(/"/g, "").trim() : ca[p];
          const y = p === "fontFamily" ? cb[p].split(",")[0].replace(/"/g, "").trim() : cb[p];
          if (x !== y) out.push(`${where}: ${el.tagName.toLowerCase()}.${el.className} ${p} ${x}, the system gives ${y}`);
        }
      });
    };
    // A click can start a transition, such as a step button moving to or
    // from its disabled color. We read styles only once every transition
    // and animation has finished, because a slow runner can still be mid-way
    // after a fixed wait. The live dot pulses forever, so we wait only on
    // the animations that end.
    const running = () => document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).length;
    const settled = async () => { for (let i = 0; i < 100 && running(); i++) await wait(20); };
    for (const g of document.querySelectorAll<HTMLElement>('#rail [data-sec][aria-expanded="false"]')) g.click();
    await wait(200);
    const keys = [...document.querySelectorAll("#rail [data-key]")].map(r => r.getAttribute("data-key")!);
    for (const k of keys){
      document.querySelector<HTMLElement>(`#rail [data-key="${CSS.escape(k)}"]`)!.click(); await wait(150);
      for (const v of ["section", "full"]){
        document.querySelector<HTMLElement>(`[data-view="${v}"]`)!.click(); await wait(150);
        await settled();
        strict(k + " " + v);
      }
      const reviews = document.querySelector<HTMLElement>('#phaseStrip [data-op="reviews"]');
      if (!reviews) continue;
      reviews.click(); await wait(150);
      const sel = document.getElementById("revSel") as HTMLSelectElement;
      for (const o of [...sel.options]){
        sel.value = o.value; sel.dispatchEvent(new Event("change", {bubbles: true})); await wait(150);
        for (const h of document.querySelectorAll<HTMLElement>('#scrReviews .adp-dl__head[aria-expanded="false"]')) h.click();
        await wait(100);
        await settled();
        strict(k + " " + o.value, "scrReviews");
        reviewed++;
      }
      document.querySelector<HTMLElement>('#scrReviews [data-view="section"]')!.click(); await wait(150);
    }
    f.remove();
    return {out: [...new Set(out)].slice(0, 20), checked, tickets: keys.length, reviewed};
  });
  expect(faults.tickets).toBeGreaterThan(3);
  expect(faults.reviewed).toBeGreaterThan(0);
  expect(faults.checked).toBeGreaterThan(100);
  expect(faults.out).toEqual([]);
});

// OT-MC012-10. The launcher's server always binds a free port, so only a
// test can bring one back on the port an open page still watches.
test("the live word returns from CACHED to WATCHING when the server restarts on its port", async ({page}) => {
  const port = await freePort();
  let s = await startServer(fixtureRoot(), port);
  try {
    await open(page, s.url);
    const chit = page.locator("#liveTxt");
    await s.stop();
    await expect(chit).toHaveText("CACHED");
    s = await startServer(fixtureRoot(), port);
    await expect(chit).toHaveText("WATCHING", {timeout: 5000});
  } finally { await s.stop(); }
});

// OT-MC012-14. The fixture ticket BX-001 carries script in a tag, an event
// handler, a javascript: link, an svg, and an iframe. None may run, and
// none may reach the page as live markup.
test("a hostile log runs no script and leaves no live markup on any screen", async ({page, server}) => {
  const dialogs: string[] = [];
  page.on("dialog", d => { dialogs.push(d.message()); d.dismiss(); });
  const live: string[] = [];
  const look = async (where: string) => {
    const found = await page.evaluate(() => [...document.querySelectorAll(
      "script:not([src]), .stage script, .stage img, .stage iframe, .stage svg, [onerror], [onload], a[href^='javascript:' i]")]
      .filter(e => e.closest("head") === null || e.closest(".stage")).map(e => e.outerHTML.slice(0, 80)));
    if (found.length) live.push(`${where}: ${found.join(" | ")}`);
  };
  await everyScreen(page, server.url, look);
  await open(page, server.url + "#v=reviews&t=BX001&s=pr-review-PR1-20261109-r1.md");
  await expect(page.locator("#scrReviews .adp-dl").first()).toBeVisible();
  await look("BX001 round 1");
  await open(page, server.url + "#t=BX001&s=sec-decision-log");
  await expect(page.locator(".stage .md").first()).toBeVisible();
  for (const a of await page.locator(".stage .md a").all()) await a.click({modifiers: ["Alt"], noWaitAfter: true}).catch(() => {});
  await look("BX001 after link clicks");
  expect(await page.evaluate(() => (window as unknown as {__adpHostile?: string}).__adpHostile)).toBeUndefined();
  expect(dialogs).toEqual([]);
  expect(live).toEqual([]);
});

// OT-MC012-16, first half. A finding card's chips and a closure note sit in
// one head row and one contents span, which must stay inline in every engine.
test("a finding card's chips and its closure note stay on their lines", async ({page, server}) => {
  await open(page, server.url + "#v=reviews&t=BX001&s=pr-review-PR1-20261109-r1.md");
  const card = page.locator("#scrReviews .adp-dl", {has: page.locator("dd", {hasText: "in round 2"})}).first();
  if (await card.locator(".adp-dl__head").getAttribute("aria-expanded") === "false") await card.locator(".adp-dl__head").click();
  await expect(card.locator(".adp-dl__head .adp-chip")).toHaveCount(3);
  const tops = await card.locator(".adp-dl__head .adp-chip").evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().top)));
  expect(tops.length).toBe(3);
  expect(new Set(tops).size).toBe(1);
  // The closed row holds its date, the round link, " · ", and the note. The
  // note's first line must share the line of the separator.
  const lines = await card.locator("dd", {hasText: "in round 2"}).evaluate(el => {
    const sep = [...el.childNodes].find(n => n.nodeType === 3 && n.textContent!.includes("·"))!;
    const note = sep.nextSibling!;
    const top = (n: Node) => { const r = document.createRange(); r.selectNodeContents(n); return Math.round(r.getClientRects()[0].top); };
    return [top(sep), top(note)];
  });
  expect(lines[1]).toBe(lines[0]);
});

// OT-MC012-16, second half. The spy names the section whose top sits at the
// stage's top, read from the selector the reader sees.
test("the scroll spy names the full-log section at the stage's top", async ({page, server}) => {
  await open(page, server.url + "#t=BX001");
  await page.click('[data-view="full"]');
  await expect(page.locator(".fsec").first()).toBeVisible();
  const keys = await page.locator(".fsec").evaluateAll(els => els.map(e => e.getAttribute("data-key")!));
  // The last sections cannot reach the stage's top, because the stage stops
  // scrolling at its end, so we check every section that can.
  const reach = await page.evaluate(() => {
    const st = document.querySelector(".stage")!, top = st.getBoundingClientRect().top;
    return [...document.querySelectorAll(".fsec")].filter(e =>
      e.getBoundingClientRect().top - top + st.scrollTop <= st.scrollHeight - st.clientHeight).length;
  });
  expect(reach).toBeGreaterThan(3);
  for (const k of keys.slice(1, reach)){
    await page.evaluate(key => {
      const st = document.querySelector(".stage")!, sec = document.querySelector(`.fsec[data-key="${key}"]`)!;
      st.scrollTop += sec.getBoundingClientRect().top - st.getBoundingClientRect().top;
    }, k);
    await expect(page.locator("#secSel")).toHaveValue(k);
  }
});

/* OT-MC012-22. The jsdom walk reads the fixture corpus. This walk reads
   the corpus at ADP_LIVE_ROOT when it is set, so a developer can run it on
   a real repo. CI has no live corpus, so there it walks the fixture. */
const HOOK_CLASSES = new Set(["shell", "main", "stage", "screen", "is-on", "doc", "secnav", "md", "sth", "wbrow", "wrow", "lgrow", "dlrow", "wbl", "wl", "is-hl", "fsec", "fsum", "rvl"]);
test("every class painted outside a rendered document comes from adp-bundle.css", async ({page}) => {
  test.setTimeout(300_000);
  const shell = new Set<string>();
  for (const sheet of ["adp-bundle.css"]){
    const css = fs.readFileSync(path.join(SCRIPTS_DIR, sheet), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const seg of css.split(/\{[^{}]*\}/)) for (const m of seg.matchAll(/\.([A-Za-z_-][A-Za-z0-9_-]*)/g)) shell.add(m[1]);
  }
  const s = await startServer(process.env.ADP_LIVE_ROOT || fixtureRoot());
  const used = new Set<string>();
  let walked = 0, reviewed = 0;
  try {
    reviewed = await everyScreen(page, s.url, async () => {
      for (const c of await page.evaluate(() => [...document.querySelectorAll("[class]")]
        .filter(el => !el.parentElement?.closest(".md")).flatMap(el => el.getAttribute("class")!.split(/\s+/)).filter(Boolean))) used.add(c);
      walked++;
    }, true);
    // The boot, each view, the drawer, two views of each ticket, each
    // ticket's reviews, and New task. Every directory in the corpus is one
    // ticket.
    const files = (await (await fetch(s.url.replace("app.html", "corpus.json"))).json() as {files: string[]}).files;
    const tickets = new Set(files.filter(f => f.includes("/")).map(f => f.split("/")[0])).size;
    expect(walked).toBe(1 + VIEW_SCREENS.length + 1 + 2 * tickets + reviewed + 1);
  } finally { await s.stop(); }
  const orphans = [...used].filter(c => !shell.has(c) && !HOOK_CLASSES.has(c)).sort();
  expect(orphans).toEqual([]);
});

// A run that logs from Phase 3 writes its first Decision Log heading above
// the Pre-Mortem Report and its later entries under a repeat heading at the
// end. The Inspector must show the cards under both headings. We give this
// test a corpus and a server of its own, so no other test's counts change.
test("the decision cards under an early Decision Log heading and a repeat heading all render", async ({page}) => {
  const root = fs.mkdtempSync(path.join(path.dirname(fixtureRoot()), "adp-browser-repeat-"));
  const dir = path.join(root, ".adp", "20261205-BX002-repeat-heading");
  fs.mkdirSync(dir, {recursive: true});
  const card = (id: string, title: string) => `### [${id}] ${title}\n- **Decision:** x\n- **Confidence:** HIGH\n- **Status:** OPEN\n\n`;
  fs.writeFileSync(path.join(dir, "audit-log.md"), "# Audit Log — BX-002\n\n## Problem Statement\nx\n\n## Recommendation Brief\nx\n\n" +
    "## Decision Log\n\n" + card("DL-001", "early one") + card("DL-002", "early two") +
    "## Pre-Mortem Report\nx\n\n## Implementation Authorization\nAll HIGH-likelihood items resolved: YES\n\n" +
    "## Decision Log\n\n" + card("DL-003", "late one"));
  const s = await startServer(root);
  try {
    for (const [key, ids] of [["sec-decision-log", ["DL-001", "DL-002"]], ["sec-decision-log-1", ["DL-003"]]] as const){
      await open(page, s.url + "#t=BX002&s=" + key);
      await expect(page.locator("#scrInspector .adp-dl").first()).toBeVisible();
      for (const id of ids) await expect(page.locator("#scrInspector .adp-dl__id", {hasText: id})).toHaveCount(1);
    }
  } finally {
    await s.stop();
    fs.rmSync(root, {recursive: true, force: true});
  }
});
