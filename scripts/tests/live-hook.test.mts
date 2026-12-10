// @vitest-environment jsdom
/* The live hook reloads the corpus on every change event, and most reloads
   find the corpus unchanged. React keeps any state update it skips until
   the next render, and an unchanged corpus never renders. So an update on
   an unchanged reload would keep that reload's corpus alive for as long as
   the page stays quiet. We count how many reloaded corpora survive a GC. */
import {test, vi} from "vitest";
import assert from "node:assert/strict";
import v8 from "node:v8";
import vm from "node:vm";
import {createElement} from "react";
import {act, cleanup, render} from "@testing-library/react";
import type {EventFeed} from "../../src/app/live.ts";
import type {Corpus, FetchFn, FetchResponse} from "../../src/lib/adp-shell-lib.ts";

const loaded: WeakRef<Corpus>[] = [];
vi.mock("../../src/lib/adp-shell-lib.ts", async importActual => {
  const S = await importActual<typeof import("../../src/lib/adp-shell-lib.ts")>();
  return {...S, loadCorpus: async (...a: Parameters<typeof S.loadCorpus>) => {
    const c = await S.loadCorpus(...a);
    if (c) loaded.push(new WeakRef(c));
    return c;
  }};
});
const {useLiveCorpus} = await import("../../src/app/live.ts");

// Node hides gc unless the flag is set, and a flag set at run time only
// reaches a fresh context.
v8.setFlagsFromString("--expose_gc");
const gc = vm.runInNewContext("gc") as () => void;

class FakeFeed {
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close(){}
}

const ok = (body: unknown): Promise<FetchResponse> =>
  Promise.resolve({ok: true, json: async () => body, text: async () => body as string});

test("a reload that finds the corpus unchanged keeps no copy of that corpus alive", async () => {
  // Each answer is a fresh object, so each load builds a new corpus with the same signature.
  const fetchFn = (async (u: string) => u === "corpus.json"
    ? ok({root: "r", files: ["T-001/audit-log.md"]})
    : ok("# T-001\n\n## Problem Statement\nA leak.\n")) as FetchFn;
  const feed = new FakeFeed();
  const openFeed = () => feed as unknown as EventFeed;
  let seen: Corpus | null = null;
  const Probe = () => { seen = useLiveCorpus(fetchFn, openFeed).corpus; return null; };
  const turn = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
  render(createElement(Probe));
  await turn();
  const RELOADS = 20;
  for (let i = 0; i < RELOADS; i++){ await act(async () => { feed.onmessage!(); }); await turn(); }
  // A WeakRef holds its target until the current job ends, so we yield before each GC.
  for (let i = 0; i < 3; i++){ await new Promise(r => setTimeout(r, 0)); gc(); }
  assert.equal(loaded.length, RELOADS + 1, "every change event ran one load");
  assert.ok(seen, "the first load rendered a corpus");
  const alive = loaded.slice(1).filter(r => r.deref()).length;
  assert.ok(alive <= 1, `${alive} of ${RELOADS} unchanged reloads still hold their corpus`);
  cleanup();
});

/* The hook skips every update that changes nothing, so a skip that is too
   eager would leave a stale or absent mark on screen. We walk an unchanged
   corpus through each state change the page shows and read the state after
   each step. */
test("an unchanged corpus still moves through stale, absent, and back to live", async () => {
  let mode: "up" | "down" | "gone" = "up";
  const fetchFn = (async (u: string) => {
    if (mode === "down") throw new Error("offline");
    if (mode === "gone") return {ok: false, status: 404} as FetchResponse;
    return u === "corpus.json" ? ok({root: "r", files: ["T-001/audit-log.md"]}) : ok("# T-001\n");
  }) as FetchFn;
  const feed = new FakeFeed();
  const openFeed = () => feed as unknown as EventFeed;
  let seen = null as ReturnType<typeof useLiveCorpus> | null;
  const Probe = () => { seen = useLiveCorpus(fetchFn, openFeed); return null; };
  const turn = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)); });
  const state = () => ({stale: seen!.stale, absent: seen!.absent, booting: seen!.booting});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  render(createElement(Probe));
  await turn();
  const first = seen!.corpus, at = seen!.at;
  assert.ok(first);
  assert.deepEqual(state(), {stale: false, absent: false, booting: false});
  await act(async () => { feed.onerror!(); });
  assert.deepEqual(state(), {stale: true, absent: false, booting: false}, "a broken stream marks the corpus stale");
  await act(async () => { feed.onmessage!(); }); await turn();
  assert.equal(seen!.stale, true, "a load while the stream stays broken keeps the stale mark");
  await act(async () => { feed.onopen!(); }); await turn();
  assert.deepEqual(state(), {stale: false, absent: false, booting: false}, "a reopen with an unchanged corpus clears the stale mark");
  mode = "down";
  await act(async () => { feed.onmessage!(); }); await turn();
  assert.deepEqual(state(), {stale: true, absent: false, booting: false}, "a failed load marks the corpus stale");
  mode = "gone";
  await act(async () => { feed.onmessage!(); }); await turn();
  assert.deepEqual(state(), {stale: true, absent: true, booting: false}, "a 404 listing marks the repo absent");
  mode = "up";
  await act(async () => { feed.onmessage!(); }); await turn();
  assert.deepEqual(state(), {stale: false, absent: false, booting: false}, "a good load clears both marks");
  assert.equal(seen!.corpus, first, "an unchanged corpus keeps its identity, so nothing re-renders from it");
  assert.equal(seen!.at, at, "an unchanged corpus keeps the time of the last real change");
  cleanup();
});
