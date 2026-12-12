// The Scanner's fee (CONVENTION section 42): from H (ScanOptions.pqHeight), each record's fee is the value of the coin
// every input spends, read with rawTxAt from its source tx once that recomputes to its txid, less the outputs, on the
// full pull and the feed rows alike, with verifyInclusion on or off (off, a record from H whose /tx height is not its
// row's, the height its event takes, fails the scan, and the next scan reads it again). Below H, and while H is null, no fee is read and
// the events are those of before. A Scanner without rawTxAt gives no fee, and from H resolve() decides nothing on such
// a record; a source rawTxAt cannot give fails the scan, and the next scan reads it again.
import assert from "node:assert/strict";
import { FeeUnknownError, deploy, mint, resolve, type ChainEvent } from "@inversealtruism/cairnx-core";
import { provenFee } from "../../src/scan-tx.js";
import { Scanner } from "../../src/scanner.js";
import { H0, KA, KB, KEYS, buildChain, type Spec } from "./scan-chain.js";

let passed = 0;
const failed: string[] = [];
const at = async (name: string, fn: () => Promise<void>) => {
  try { await fn(); passed++; console.log("  ok", name); }
  catch (e) { failed.push(name); console.log("  FAIL", name, "\n   ", (e as Error).message.split("\n").slice(0, 4).join("\n    ")); }
};

const H = H0 + 4, TIP = H0 + 60;
// The deploy below H spends one coin of 1,000,000 (a fee under the minimum, which the chain refused below H: no record
// below H is read for its fee). The mint at H spends two coins (20,000,000 and 6,000,000) and pays 1,001: a fee of
// 25,998,999. The attestation spends one coin of 5,000,500 and pays 1,002: 4,999,498, under the Attest minimum.
const specs: Spec[] = [
  { kind: "propose", rec: deploy({ ticker: "FEE", decimals: 0, supply: "1000", mint: "open", mintLimit: "100" }), proposer: KA, height: H0 },
  { kind: "propose", rec: mint({ ticker: "FEE", amount: "100" }), proposer: KB, height: H, coins: [20_000_000, 6_000_000] },
  { kind: "attest", of: 0, attester: KB, score: 1, confidence: 0, height: H + 2, coins: [5_000_500] },
];
const chain = buildChain(specs, { keys: KEYS });
const [D, M, T] = chain.txs.map((x) => x.txid) as [string, string, string];
const feeOf = (evs: ChainEvent[], id: string) => evs.find((e) => (e.kind === "propose" ? e.id : e.txid) === id)?.fee;
const fees = (evs: ChainEvent[]) => [feeOf(evs, D), feeOf(evs, M), feeOf(evs, T)];
const HONEST = [undefined, "25998999", "4999498"];

/** The node's rawTxAt over the chain, counting reads; `missing` is a txid it does not serve. */
const nodeOf = (missing: string | null = null) => {
  const v = chain.verified({ verifiedTip: TIP }), raw = v.rawTxAt!, log: string[] = [];
  return { v, log, rawTxAt: async (id: string) => { log.push(id); if (id === missing) throw new Error(`node has no transaction ${id}`); return raw(id); } };
};
const scanner = (o: { verify: boolean; pqHeight?: number | null; rawTx?: boolean; missing?: string | null; tip?: () => number }) => {
  const n = nodeOf(o.missing ?? null);
  const fetch = ((url: string) => chain.indexer({ tip: o.tip?.() ?? TIP })(url)) as unknown as typeof globalThis.fetch;
  const base = o.verify ? { ...n.v, rawTxAt: n.rawTxAt } : o.rawTx === false ? {} : { rawTxAt: n.rawTxAt };
  return { n, s: new Scanner({ indexerUrl: "http://idx", fetch, ...base, ...(o.pqHeight === undefined ? {} : { pqHeight: o.pqHeight }) }) };
};

await at("from H with verifyInclusion: each record carries the fee of all its inputs, and resolve() voids the short one", async () => {
  const { s } = scanner({ verify: true, pqHeight: H });
  const { events } = await s.scan();
  assert.deepEqual(fees(events), HONEST);
  const r = resolve(events, TIP, { pqHeight: H });
  assert.equal(r.tokens.FEE?.minted, "100", "the mint that paid the minimum applies");
  assert.ok(r.events.some((e) => e.id === T && e.code === "FEE_BELOW_MINIMUM"), "the attestation under the minimum is void");
});

await at("from H with verifyInclusion off and rawTxAt: the same fees", async () => {
  const { s } = scanner({ verify: false, pqHeight: H });
  assert.deepEqual(fees((await s.scan()).events), HONEST);
});

await at("a record at H itself carries its fee; one at H with H one block higher carries none", async () => {
  assert.equal(feeOf((await scanner({ verify: true, pqHeight: H }).s.scan()).events, M), "25998999");
  assert.equal(feeOf((await scanner({ verify: true, pqHeight: H + 1 }).s.scan()).events, M), undefined);
});

await at("paired: with H unnamed and with H above every record, the events are those without the fee path, and no source past input 0 is read", async () => {
  const off = (await new Scanner({ indexerUrl: "http://idx", fetch: chain.indexer({ tip: TIP }) }).scan()).events;
  for (const pqHeight of [null, TIP + 1]) {
    const on = scanner({ verify: true, pqHeight }), plain = scanner({ verify: false, pqHeight });
    const a = (await on.s.scan()).events, b = (await plain.s.scan()).events;
    assert.deepEqual(a, off, `verifyInclusion on, H ${pqHeight}`);
    assert.deepEqual(b, off, `verifyInclusion off with rawTxAt, H ${pqHeight}`);
    assert.equal(plain.n.log.length, 0, "with the flag off nothing is read from the node below H");
    const second = chain.txs[1]!.tx.inputs[1]!.prevTxid;
    assert.ok(!on.n.log.includes(second), "the source of a second input is not read below H");
  }
});

await at("a Scanner without rawTxAt gives no fee, and from H resolve() decides nothing on its records", async () => {
  const { s } = scanner({ verify: false, pqHeight: H, rawTx: false });
  const { events } = await s.scan();
  assert.deepEqual(fees(events), [undefined, undefined, undefined]);
  assert.throws(() => resolve(events, TIP, { pqHeight: H }), (e: unknown) => e instanceof FeeUnknownError && e.reason === "absent" && e.height === H);
  assert.equal(resolve(events, TIP, { pqHeight: null }).tokens.FEE?.minted, "100", "paired: with H null the same events resolve");
});

await at("a source rawTxAt cannot give fails the scan, nothing short is kept, and the next scan reads it", async () => {
  const second = chain.txs[1]!.tx.inputs[1]!.prevTxid;
  for (const verify of [true, false]) {
    let missing: string | null = second;
    const n = nodeOf(), v = chain.verified({ verifiedTip: TIP });
    const rawTxAt = async (id: string) => { if (id === missing) throw new Error(`node has no transaction ${id}`); return n.rawTxAt(id); };
    const s = new Scanner({ indexerUrl: "http://idx", fetch: chain.indexer({ tip: TIP }), ...(verify ? v : {}), rawTxAt, pqHeight: H });
    await assert.rejects(s.scan(), /node has no transaction/);
    missing = null;
    assert.deepEqual(fees((await s.scan()).events), HONEST, `verifyInclusion ${verify}`);
  }
});

await at("a source that does not recompute to its txid fails the scan", async () => {
  const second = chain.txs[1]!.tx.inputs[1]!.prevTxid, v = chain.verified({ verifiedTip: TIP });
  const rawTxAt = async (id: string) => {
    const tx = await v.rawTxAt!(id);
    return id === second ? { ...tx, outputs: tx.outputs.map((o) => ({ ...o, value: 60_000_000 })) } : tx;
  };
  await assert.rejects(new Scanner({ indexerUrl: "http://idx", fetch: chain.indexer({ tip: TIP }), ...v, rawTxAt, pqHeight: H }).scan(), /no source given recomputes to it/);
});

await at("a transaction whose two inputs spend one outpoint is refused, never given its coin twice", async () => {
  const n = nodeOf(), m = chain.txs[1]!, in0 = m.tx.inputs[0]!;
  assert.equal(await provenFee(n.rawTxAt, M, m.tx), "25998999", "paired: the record's own two coins give its fee");
  await assert.rejects(provenFee(n.rawTxAt, M, { ...m.tx, inputs: [in0, { ...in0 }] }), /which an earlier input spends/);
});

// With verifyInclusion off the indexer places a record twice, by its row (the event's height) and by its /tx answer.
const skewed = (rowHeight: Record<string, number>, pqHeight: number) => {
  const n = nodeOf(), fetch = ((url: string) => chain.indexer({ tip: TIP, rowHeight })(url)) as unknown as typeof globalThis.fetch;
  return { n, s: new Scanner({ indexerUrl: "http://idx", fetch, rawTxAt: n.rawTxAt, pqHeight }) };
};
const sourcesOf = (i: number) => chain.txs[i]!.tx.inputs.map((x) => x.prevTxid);

await at("verifyInclusion off: a row below H whose /tx answer says H carries no fee, and no source of it is read", async () => {
  const { n, s } = skewed({ [M]: H - 1 }, H), { events } = await s.scan();
  const m = events.find((e) => e.kind === "propose" && e.id === M)!;
  assert.equal(m.height, H - 1);
  assert.equal(m.fee, undefined, "an event below H carries no fee");
  assert.ok(!sourcesOf(1).some((id) => n.log.includes(id)) && !n.log.includes(M), "nothing of it is read from the node");
  assert.equal(resolve(events, TIP, { pqHeight: H }).tokens.FEE?.minted, "100", "below H the fee-less record is taken");
});

await at("verifyInclusion off: a row at H whose /tx answer says H - 1 fails the scan, and no source of it is read", async () => {
  const { n, s } = skewed({ [M]: H + 1 }, H + 1);
  await assert.rejects(s.scan(), /its row is at \d+ and \/tx places it at \d+, so its fee from H is not read/);
  assert.ok(!sourcesOf(1).some((id) => n.log.includes(id)), "no source of it is read");
});

await at("verifyInclusion off: one /tx answer a block low for a record from H fails that scan alone; the same Scanner's next scans carry its fee and resolve() decides", async () => {
  // The row keeps the record's height; /tx answers one block low once, then agrees again.
  let lag = true;
  const base = chain.indexer({ tip: TIP }), path = `/tx/${T}`;
  const fetch = (async (url: string) => {
    const r = await base(url);
    if (!lag || new URL(url).pathname !== path) return r;
    const j = (await r.json()) as { height: number };
    return { ok: true, status: 200, json: async () => ({ ...j, height: j.height - 1 }) } as unknown as Response;
  }) as unknown as typeof globalThis.fetch;
  const s = new Scanner({ indexerUrl: "http://idx", fetch, rawTxAt: nodeOf().rawTxAt, pqHeight: H });
  await assert.rejects(s.scan(), /its row is at \d+ and \/tx places it at \d+, so its fee from H is not read/);
  lag = false;
  for (const k of [1, 2]) {
    const { events } = await s.scan();
    assert.deepEqual(fees(events), HONEST, `scan ${k} after the refused one: every fee from H`);
    assert.ok(resolve(events, TIP, { pqHeight: H }).events.some((e) => e.id === T && e.code === "FEE_BELOW_MINIMUM"), `scan ${k}: resolve() decides the record`);
  }
});

await at("verifyInclusion off: a row height written as a decimal string still carries the fee when /tx agrees", async () => {
  const { s } = skewed({ [M]: String(H) as unknown as number }, H), { events } = await s.scan();
  const m = events.find((e) => e.kind === "propose" && e.id === M)!;
  assert.equal(m.height, H);
  assert.equal(m.fee, "25998999", "the row's height read as the event reads it");
});

await at("the feed rows carry the fee as the full pull does", async () => {
  let tip = H + 1;
  const paths: string[] = [], n = nodeOf();
  const fetch = ((url: string) => { paths.push(new URL(url).pathname); return chain.indexer({ tip })(url); }) as unknown as typeof globalThis.fetch;
  const s = new Scanner({ indexerUrl: "http://idx", fetch, rawTxAt: n.rawTxAt, pqHeight: H });
  const first = await s.scan();
  assert.equal(first.anchor.branch, "one");
  assert.deepEqual(fees(first.events), [undefined, "25998999", undefined]);
  tip = TIP;
  paths.length = 0;
  const grown = await s.scan();
  assert.ok(paths.includes("/attestations") && !paths.some((p) => p.startsWith("/domain/")), `the second scan read the feed, not a full pull: ${paths.join(" ")}`);
  assert.deepEqual(fees(grown.events), HONEST, "the attestation read from the chain-order feed carries its fee");
  assert.deepEqual(grown.events, (await scanner({ verify: false, pqHeight: H }).s.scan()).events, "and the events equal a fresh full pull's");
});

console.log(`\nscan-fee: ${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);
