// The light client's rules of H, the fork height (Plan 94 S1g), as the node applies them: the header's version from H
// (chain/index.rs and state/utxo.rs), the clock bound of ten minutes from H with the exception of a header stamped
// exactly its parent's time plus 60 s (chain/index.rs, "the hour, last"), the two-hour bound kept for stored headers,
// and the coinbase's signature root in the block bind (state/utxo.rs validate_coinbase_scriptsig_pq). Offline: the
// header rules run on the committed mainnet fixture with H placed inside it; a header changed to test a rule fails
// later on its proof of work, so the rule under test passed when the error is the proof of work's or the bits'.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LightClient, applyKeyRecords, bindBlockBody, bindBlockTxs, emptyKeyRecordState, type HeaderProvider, type VerifiedHeader } from "../src/index.js";
import type { CsdClient, RpcTxJson } from "@inversealtruism/csd-client";
import {
  COINBASE_TXID, COINBASE_VOUT, HEADER_BYTES, KEY_RECORDS_FROM, LWMA_WINDOW, PQ_HEIGHT, headerHash, hx, merkleRoot, serializeHeader, sigTreeRoot, txid, u64,
  type BlockHeader, type Tx,
} from "@inversealtruism/csd-codec";

let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { if (c) { pass++; console.log("  ✅ " + n); } else { fail++; console.log("  ❌ " + n); } };
const errOf = (f: () => unknown): string => { try { f(); return ""; } catch (e) { return e instanceof Error ? e.message : String(e); } };
const passedTime = (e: string) => e !== "" && !/time|version/.test(e) && /PoW|bad bits/.test(e);

type Fx = { from: number; tip: number; headers: { height: number; hash: string; header: BlockHeader; txids: string[] }[] };
const FX = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures-headers.json"), "utf8")) as Fx;
const byH = new Map(FX.headers.map((h) => [h.height, h]));
const provider: HeaderProvider = async (h) => { const r = byH.get(h)!; return { header: r.header, hash: r.hash, txids: r.txids }; };
const CP = FX.from + LWMA_WINDOW - 1;
const seed = FX.headers.slice(0, LWMA_WINDOW).map((h) => ({ height: h.height, header: h.header, hash: h.hash }));
const cpHash = byH.get(CP)!.hash;
const H = FX.tip; // the fixture's last header is the first under the rules of H
const tip = byH.get(H)!, parentTime = Number(byH.get(H - 1)!.header.time);
const realNow = Date.now;
const atClock = <T>(secs: number, f: () => T): T => { Date.now = () => secs * 1000; try { return f(); } finally { Date.now = realNow; } };
const client = async (pqHeight: number | null) => {
  const lc = new LightClient({ headerProvider: provider, pqHeight });
  lc.seedTrusted(seed, cpHash);
  await lc.sync(H - 1);
  return lc;
};
/** The fixture's header at H with another version and time: its hash changes, so it fails on its proof of work once
 *  the version and time rules pass. */
const at = (version: number, time: number): BlockHeader => ({ ...tip.header, version, time } as BlockHeader);

console.log("H is a height above 0 or null:");
for (const bad of [0, -1, 1.5, "5", Number.NaN]) ok(`LightClient refuses pqHeight ${String(bad)}`, /H must be a height above 0 or null/.test(errOf(() => new LightClient({ pqHeight: bad as never }))));
ok("paired: null and 1 are taken; absent is csd-codec's PQ_HEIGHT", new LightClient({ pqHeight: null }).pqHeight === null &&
  new LightClient().pqHeight === PQ_HEIGHT && new LightClient({ pqHeight: undefined }).pqHeight === PQ_HEIGHT && new LightClient({ pqHeight: 1 }).pqHeight === 1);

console.log("the header's version from H:");
{
  const lc = await client(H);
  ok("below H a version-1 header is taken (the sync to H - 1)", lc.tip!.height === H - 1);
  ok("at H the real version-1 header is refused on its version", /header version at 27671 is 1.*must be 2/.test(errOf(() => lc.ingest(H, tip.header, tip.hash))));
  ok("at H a version-2 header passes the version rule", passedTime(atClock(Number(tip.header.time), () => errOf(() => lc.ingest(H, at(2, Number(tip.header.time)))))));
  const before = await client(H + 1);
  ok("paired: with H one above, the real header at the same height ingests", errOf(() => before.ingest(H, tip.header, tip.hash)) === "");
  const none = await client(null);
  ok("paired: with H unnamed, the real header ingests", errOf(() => none.ingest(H, tip.header, tip.hash)) === "");
  const lcSeed = new LightClient({ headerProvider: provider, pqHeight: CP });
  ok("a trusted seed reaching H is refused on its version", new RegExp(`header version at ${CP} is 1`).test(errOf(() => lcSeed.seedTrusted(seed, cpHash))));
  const lcR = await client(H + 1);
  const snap = lcR.toSnapshot();
  ok("a snapshot restore holding a header at or above H checks its version",
    /header version at 27670 is 1/.test(errOf(() => LightClient.fromSnapshot(snap, { pqHeight: H - 1 }))) && errOf(() => LightClient.fromSnapshot(snap, { pqHeight: H })) === "");
}

console.log("the clock bound of a fresh header: ten minutes from H, two hours before, and the parent's time plus 60 s:");
{
  const lc = await client(H), pre = await client(H + 1);
  const t = parentTime + 1000;
  const fresh = (c: LightClient, h: BlockHeader, now: number) => atClock(now, () => errOf(() => c.ingest(H, h)));
  ok("at H, 600 s ahead of the clock passes", passedTime(fresh(lc, at(2, t), t - 600)));
  ok("at H, 601 s ahead of the clock is refused", /time too far in future at 27671: \d+ > now\+600/.test(fresh(lc, at(2, t), t - 601)));
  ok("before H, 601 s ahead passes (the two-hour bound)", passedTime(fresh(pre, at(1, t), t - 601)));
  ok("before H, 7,201 s ahead is refused", /now\+7200/.test(fresh(pre, at(1, t), t - 7201)));
  const exact = parentTime + 60;
  ok("at H, a header stamped exactly its parent's time plus 60 s passes however far ahead of the clock", passedTime(fresh(lc, at(2, exact), exact - 100_000)));
  ok("at H, one second later than that is held to the clock bound", /now\+600/.test(fresh(lc, at(2, exact + 1), exact - 100_000)));
  ok("before H the exception does not exist", /now\+7200/.test(fresh(pre, at(1, exact), exact - 100_000)));
  ok("tryReorg applies the same bound", /now\+600/.test(atClock(t - 601, () => lc.tryReorg([{ height: H, header: at(2, t) }]).reason ?? "")));
}

console.log("stored headers keep the two-hour bound, and the exception from H:");
{
  const pack = (hs: BlockHeader[]) => { const out = new Uint8Array(hs.length * HEADER_BYTES); hs.forEach((h, i) => out.set(serializeHeader(h), i * HEADER_BYTES)); return out; };
  const below = FX.headers.filter((h) => h.height < H).map((h) => h.header);
  const records = (last: BlockHeader) => pack([...below, last]);
  const opts = { headerProvider: provider, checkpoints: { [CP]: cpHash }, pqHeight: H };
  const restore = (last: BlockHeader, now: number, stored: boolean) =>
    atClock(now, () => LightClient.fromRecords(records(last), { firstHeight: FX.from, anchorHeight: CP, stored }, opts));
  const t = parentTime + 1000;
  const s1 = await restore(at(2, t), t - 3000, true), l1 = await restore(at(2, t), t - 3000, false);
  ok("stored: a record at H 3,000 s ahead of the clock passes the time rules", s1.failed?.height === H && passedTime(s1.failed.reason));
  ok("not stored: the same record is held to ten minutes and refused", l1.failed?.height === H && /now\+600/.test(l1.failed.reason));
  // The clock exactly two hours behind the parent: every real record below H is within the bound, the record at H is not.
  const exact = parentTime + 60, behind = parentTime - 7200;
  const s2 = await restore(at(2, exact), behind, true), s3 = await restore(at(2, exact + 1), behind, true);
  ok("stored: a record at H stamped its parent's time plus 60 s passes past the two hours", s2.failed?.height === H && passedTime(s2.failed.reason));
  ok("stored: one second later is held to the two hours", s3.failed?.height === H && /now\+7200/.test(s3.failed.reason));
  const honest = await atClock(Number(tip.header.time), () => LightClient.fromRecords(pack(FX.headers.map((h) => h.header)), { firstHeight: FX.from, anchorHeight: CP, stored: true }, { ...opts, pqHeight: H + 1 }));
  ok("paired: the real records restore whole with stored set and H above them", !honest.failed && honest.client.tip!.hash === tip.hash);
  const base = await client(H + 1);
  const snap = base.toSnapshot();
  const changed = at(2, t);
  snap.headers.push({ height: H, hash: headerHash(changed), header: changed, chainwork: "0", trusted: false });
  ok("a snapshot restore keeps the two-hour bound at H", passedTime(atClock(t - 3000, () => errOf(() => LightClient.fromSnapshot(snap, { pqHeight: H })))));
}

console.log("the coinbase's signature root in the block bind:");
const BH = 200_000;
const leTxid = (n: number) => "0x" + n.toString(16).padStart(2, "0").repeat(32);
const spend = (n: number, sig: string): Tx => ({ version: 1, inputs: [{ prevTxid: leTxid(n), vout: 0, scriptSig: sig }], outputs: [{ value: 10 + n, scriptPubkey: "0x" + "09".repeat(20) }], locktime: 0, app: { type: "None" } });
const coinbase = (area: Uint8Array, version = 1): Tx => ({ version, inputs: [{ prevTxid: COINBASE_TXID, vout: COINBASE_VOUT, scriptSig: hx(area) }], outputs: [{ value: 5_000_000_000, scriptPubkey: "0x" + "01".repeat(20) }], locktime: BH, app: { type: "None" } });
const areaOf = (height: number, root: string, memo = new Uint8Array(0), version = 1) => {
  const r = new Uint8Array(8 + 1 + 32 + memo.length);
  r.set(u64(height), 0); r[8] = version; r.set(Buffer.from(root.slice(2), "hex"), 9); r.set(memo, 41);
  return r;
};
const toRpc = (tx: Tx): RpcTxJson => ({
  txid: txid(tx), version: tx.version, locktime: tx.locktime, app: { type: "None" },
  inputs: tx.inputs.map((i) => ({ prev_txid: i.prevTxid, vout: i.vout, script_sig: i.scriptSig })),
  outputs: tx.outputs.map((o) => ({ value: o.value, script_pubkey: o.scriptPubkey })),
});
const a = spend(7, "0x" + "aa".repeat(99)), b = spend(8, "0x" + "bb".repeat(99));
const honestRoot = sigTreeRoot([coinbase(new Uint8Array(41)), a, b]);
const block = (cb: Tx, rest: Tx[] = [a, b], height = BH) => {
  const txs = [cb, ...rest];
  const header = { version: 2, prev: "0x" + "00".repeat(32), merkle: merkleRoot(txs.map(txid)), time: 0, bits: 0, nonce: 0 } as BlockHeader;
  const verified: VerifiedHeader = { height, hash: headerHash(header), header, chainwork: 0n };
  return { txs, json: txs.map(toRpc), verified };
};
// A served body with one signature byte changed: the txids strip signature areas, so it hashes to the same merkle root.
const tamper = (json: RpcTxJson[]) => json.map((j, i) => i === 1 ? { ...j, inputs: [{ ...j.inputs[0]!, script_sig: "0x" + "aa".repeat(98) + "ab" }] } : j);
{
  const good = block(coinbase(areaOf(BH, honestRoot, new Uint8Array([1, 2, 3]))));
  const bind = (json: RpcTxJson[], v = good.verified, h: number | null = BH) => bindBlockTxs(json, v, h);
  const refused = (r: ReturnType<typeof bindBlockTxs>, re: RegExp) => !r.ok && r.kind === "body-mismatch" && re.test(r.reason);
  ok("an honest block at H binds", bind(good.json).ok);
  ok("a served signature byte changed: refused at H on the root", refused(bind(tamper(good.json)), /signature root is not the root of the served transactions/));
  ok("the same body with H unnamed binds, as today: the signature bytes are committed by nothing", bindBlockTxs(tamper(good.json), good.verified, null).ok);
  ok("the same body below H binds", bind(tamper(good.json), { ...good.verified, height: BH - 1 }, BH).ok);
  ok("the body as text, through bindBlockBody, is refused at H and binds without H",
    refused(bindBlockBody(JSON.stringify({ ok: true, txs: tamper(good.json) }), good.verified, BH), /signature root/) &&
    bindBlockBody(JSON.stringify({ ok: true, txs: tamper(good.json) }), good.verified, null).ok);
  const swapped = block(coinbase(areaOf(BH, honestRoot)), [b, a]);
  ok("the transactions in another order: refused on the root (the tree is ordered)", refused(bind(swapped.json, swapped.verified), /signature root/));
  ok("paired: that order with its own root binds", bind(block(coinbase(areaOf(BH, sigTreeRoot([coinbase(new Uint8Array(41)), b, a]))), [b, a]).json, block(coinbase(areaOf(BH, sigTreeRoot([coinbase(new Uint8Array(41)), b, a]))), [b, a]).verified).ok);
  const alone = block(coinbase(areaOf(BH, sigTreeRoot([coinbase(new Uint8Array(41))]))), []);
  ok("a block holding its coinbase alone binds with the empty tree's root",
    sigTreeRoot([coinbase(new Uint8Array(41))]) === "0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" && bind(alone.json, alone.verified).ok);
  const memo215 = new Uint8Array(256 - 41), short = areaOf(BH, honestRoot).slice(0, 40);
  const b256 = block(coinbase(areaOf(BH, honestRoot, memo215))), b257 = block(coinbase(areaOf(BH, honestRoot, new Uint8Array(216)))), b40 = block(coinbase(short));
  ok("a coinbase area of 256 bytes binds, of 257 or 40 is refused",
    bind(b256.json, b256.verified).ok && refused(bind(b257.json, b257.verified), /257 bytes, not 41 to 256/) && refused(bind(b40.json, b40.verified), /40 bytes, not 41 to 256/));
  const wrongH = block(coinbase(areaOf(BH + 1, honestRoot)));
  ok("a coinbase that names another height is refused", refused(bind(wrongH.json, wrongH.verified), /does not start with the block's height/));
  const v2 = block(coinbase(areaOf(BH, honestRoot, undefined, 2)));
  ok("a coinbase version byte of 2 is refused", refused(bind(v2.json, v2.verified), /version byte is 2, not 1/));
  const txv2 = block(coinbase(areaOf(BH, honestRoot), 2));
  ok("a coinbase transaction of version 2 is refused", refused(bind(txv2.json, txv2.verified), /coinbase's version is 2, not 1/));
  const twoIn = coinbase(areaOf(BH, honestRoot));
  twoIn.inputs.push({ prevTxid: leTxid(9), vout: 0, scriptSig: "0x" });
  const cbTwo = block(twoIn);
  ok("a coinbase with a second input is refused at H", refused(bind(cbTwo.json, cbTwo.verified), /tx 0 is not a coinbase/));
  const noCb = block(a, [b]);
  ok("a block whose first transaction is not a coinbase is refused at H", refused(bind(noCb.json, noCb.verified), /tx 0 is not a coinbase/));
  for (const badH of [0, -1, "200000"]) ok(`bindBlockTxs refuses H ${JSON.stringify(badH)}`, /H must be a height above 0 or null/.test(errOf(() => bindBlockTxs(good.json, good.verified, badH as never))));
  ok("bindBlockBody refuses a bad H before it reads the body (not JSON, H 0: a throw, not a result)",
    /H must be a height above 0 or null/.test(errOf(() => bindBlockBody("not json", good.verified, 0 as never))));
  const v1 = { ...good.verified, header: { ...good.verified.header, version: 1 } };
  const r1 = bindBlockTxs(good.json, v1, BH);
  ok("called directly, a header of version 1 at H is malformed; below H it binds",
    !r1.ok && r1.kind === "malformed" && /header version 1/.test(r1.reason) && bindBlockTxs(good.json, { ...v1, height: BH - 1 }, BH).ok === true);
  const badV = bindBlockTxs(good.json, { ...good.verified, height: 1.5 } as never, BH), badV2 = bindBlockTxs(good.json, { ...good.verified, height: "200000" } as never, null);
  ok("a verified height that is not a height is malformed, with H and without", !badV.ok && badV.kind === "malformed" && !badV2.ok && badV2.kind === "malformed");

  // verifyTxInclusion passes the client's H to the bind: a node serving the tampered body is caught there.
  const fake = (json: RpcTxJson[]) => ({
    tx: async () => ({ ok: true, height: BH }),
    blockByHeight: async () => ({ ok: true, hash: good.verified.hash, height: BH, header: {}, txs: json }),
  }) as unknown as CsdClient;
  const incl = async (json: RpcTxJson[], pqHeight: number | null) => {
    const lc = new LightClient({ client: fake(json), pqHeight });
    lc.baseHeight = BH;
    (lc.chain as VerifiedHeader[]).push(good.verified);
    return lc.verifyTxInclusion(txid(a));
  };
  const caught = await incl(tamper(good.json), BH), honest = await incl(good.json, BH), before = await incl(tamper(good.json), null);
  ok("verifyTxInclusion with H: the tampered body is not a verified inclusion", caught.included === false && /signature root/.test(caught.reason ?? ""));
  ok("paired: the honest body is a verified inclusion", honest.included === true && honest.trustLevel === "verified-inclusion");
  ok("without H the tampered body is a verified inclusion, carrying the served signature", before.included === true && before.tx?.inputs[0]?.script_sig.endsWith("ab") === true);
}

console.log("csd-codec's PQ_HEIGHT and KEY_RECORDS_FROM, the one home of H and K once named:");
{
  const g = block(coinbase(areaOf(BH, honestRoot)));
  ok("they are a pair every reader takes: the light client, the key-record fold and the block bind",
    errOf(() => new LightClient({ pqHeight: PQ_HEIGHT })) === "" &&
    errOf(() => applyKeyRecords(emptyKeyRecordState(), [], { keyRecordsFrom: KEY_RECORDS_FROM, pqHeight: PQ_HEIGHT })) === "" &&
    errOf(() => bindBlockTxs(g.json, g.verified, PQ_HEIGHT)) === "");
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
