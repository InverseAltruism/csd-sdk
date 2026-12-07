// The author of a block read (block-read.ts bindServed, csd-crypto recordAuthor): the owner of the coin input 0
// spends. Input 0 must also carry that owner's 99-byte signature over the sighash at every height, except from the fork
// height H, where an input 0 in the new form's shape gives the owner on its own. Over the recorded node captures, recordAuthor with H null
// and with H at 0 equals authorOf on every transaction whose source the capture holds, so the change moves no replay.
import { readFileSync } from "node:fs";
import { COINBASE_TXID, COINBASE_VOUT, SCRIPTSIG_NEW_TAG, SLH_SIG_BYTES, headerHash, merkleRoot, sighash, txid, type Tx } from "@inversealtruism/csd-codec";
import { rpcHeaderToHeader, rpcTxToTx, type RpcTxJson } from "@inversealtruism/csd-client";
import { authorOf, buildScriptSig, keygen, recordAuthor, signDigest } from "@inversealtruism/csd-crypto";
import { bindServed, headerOf, readBound, type Pick } from "../src/block-read.js";
import { httpSessions } from "../src/http.js";
import { ReplicaConfigError, SourceError } from "../src/index.js";
import { done, ok } from "./check.js";
import { NODE, blockAt, cap, edit, node, type Answers } from "./node-harness.js";

type Capture = { answers: Record<string, string> };
const captures: [string, Capture][] = [
  ["node-blocks-29860-30300", cap],
  ["node-blocks-29815-29859", JSON.parse(readFileSync(new URL("./fixtures/node-blocks-29815-29859.json", import.meta.url), "utf8")) as Capture],
];

console.log("recordAuthor equals authorOf over the recorded captures, below H and from H:");
let compared = 0, authored = 0, noSource = 0, differ = 0;
for (const [name, c] of captures) {
  const blocks = Object.entries(c.answers).filter(([p]) => p.startsWith("/block/height/")).map(([, t]) => JSON.parse(t) as { height: number; txs: RpcTxJson[] });
  const known = new Map<string, Tx>();
  for (const [p, t] of Object.entries(c.answers)) if (p.startsWith("/tx/")) { const tx = rpcTxToTx((JSON.parse(t) as { tx: RpcTxJson }).tx); known.set(txid(tx), tx); }
  for (const b of blocks) for (const j of b.txs) { const tx = rpcTxToTx(j); known.set(txid(tx), tx); }
  for (const b of blocks) {
    for (const [pos, j] of b.txs.entries()) {
      if (pos === 0) continue;
      const tx = rpcTxToTx(j), in0 = tx.inputs[0]!, src = known.get(in0.prevTxid.toLowerCase());
      if (src === undefined) { noSource++; continue; }
      const old = authorOf(tx, src.outputs[in0.vout]?.scriptPubkey);
      const below = recordAuthor(tx, src, { height: b.height, pqHeight: null }), from = recordAuthor(tx, src, { height: b.height, pqHeight: 0 });
      compared++;
      if (old !== null) authored++;
      if (below !== old || from !== old) { differ++; console.log(`    differs: ${name} ${b.height}:${pos} authorOf ${old} below ${below} from ${from}`); }
    }
  }
}
ok(`every transaction past the coinbase whose source the captures hold: ${compared} compared, ${authored} with an author, ${noSource} without a source, ${differ} differ`,
  differ === 0 && compared === 80 && authored === 80 && noSource === 10);

console.log("bindServed with H:");
const EV = 30_228, b0 = blockAt(cap.answers, EV), member = b0.txs[2]!, memberId = member.txid;
const session = (a: Answers) => { const n = node({ answers: { ...cap.answers, ...a } }); return { n, s: httpSessions(NODE, { fetch: n.f })(new AbortController().signal) }; };
const only = (id: string): Pick => (txs) => txs.filter((t) => t.txid === id);
async function authorAt(a: Answers, height: number, id: string, pqHeight?: number | null): Promise<{ author: string | null; code: string | null; reads: number }> {
  const { n, s } = session(a);
  try {
    const served = headerOf(JSON.parse(a[`/block/height/${height}`] ?? cap.answers[`/block/height/${height}`]!), height, null);
    // undefined: the call shape of today's feeds, which pass no H.
    const b = pqHeight === undefined ? await bindServed(s, served, only(id)) : await bindServed(s, served, only(id), pqHeight);
    return { author: b.authors.get(id) ?? null, code: null, reads: n.reads(/^\/tx\//) };
  } catch (e) {
    return { author: null, code: e instanceof SourceError ? e.code : e instanceof ReplicaConfigError ? "CONFIG" : String(e), reads: n.reads(/^\/tx\//) };
  }
}
const honest = await authorAt({}, EV, memberId);
ok("the honest member's author is bound with H unnamed", /^0x[0-9a-f]{40}$/.test(honest.author ?? ""));
ok("with H above its height and with H at its height the same author", (await authorAt({}, EV, memberId, EV + 1)).author === honest.author &&
  (await authorAt({}, EV, memberId, EV)).author === honest.author);

const resig = signDigest(sighash(rpcTxToTx(member)), keygen().priv);
const resigned = edit(cap.answers, EV, (b) => { b.txs[2]!.inputs[0]!.script_sig = buildScriptSig(resig.sig64, resig.pub33); });
ok("a member re-signed by another key: AUTHOR_UNBOUND with H unnamed and with H above it",
  (await authorAt(resigned, EV, memberId)).code === "AUTHOR_UNBOUND" && (await authorAt(resigned, EV, memberId, EV + 1)).code === "AUTHOR_UNBOUND");
ok("the same member from H: still AUTHOR_UNBOUND, its old-form signature checked at every height", (await authorAt(resigned, EV, memberId, EV)).code === "AUTHOR_UNBOUND");

const area = "0x" + SCRIPTSIG_NEW_TAG.toString(16).padStart(2, "0") + "20".repeat(32) + "ab".repeat(SLH_SIG_BYTES);
const newForm = edit(cap.answers, EV, (b) => { b.txs[2]!.inputs[0]!.script_sig = area; });
ok("a member whose input 0 is a 7,889-byte new-form area: the coin's owner from H", (await authorAt(newForm, EV, memberId, EV)).author === honest.author);
ok("the same member below H and with H unnamed: AUTHOR_UNBOUND",
  (await authorAt(newForm, EV, memberId, EV + 1)).code === "AUTHOR_UNBOUND" && (await authorAt(newForm, EV, memberId, null)).code === "AUTHOR_UNBOUND");

// A transaction past the coinbase whose input 0 is a coinbase input (the node refuses one; a host can serve it): the
// block is re-hashed so that it binds.
let cbId = "";
const coinbaseIn = edit(cap.answers, EV, (b) => {
  const t = b.txs[2]!;
  t.inputs[0] = { ...t.inputs[0]!, prev_txid: COINBASE_TXID, vout: COINBASE_VOUT };
  cbId = t.txid = txid(rpcTxToTx(t));
  b.header.merkle = merkleRoot(b.txs.map((x) => x.txid));
  b.hash = headerHash(rpcHeaderToHeader(b.header as never));
});
const cb = [await authorAt(coinbaseIn, EV, cbId, null), await authorAt(coinbaseIn, EV, cbId, EV)];
ok("a member whose input 0 is a coinbase input: AUTHOR_UNBOUND with H unnamed and from H, and no source read",
  cb.every((r) => r.code === "AUTHOR_UNBOUND" && r.reads === 0), JSON.stringify(cb));

console.log("readBound with H, and an H that is not one:");
async function viaReadBound(a: Answers, height: number, id: string, pqHeight: number | null) {
  const { n, s } = session(a);
  try { return { author: (await readBound(s, height, only(id), null, pqHeight)).authors.get(id) ?? null, code: null, reads: n.log.length }; }
  catch (e) { return { author: null, code: e instanceof SourceError ? e.code : e instanceof ReplicaConfigError ? "CONFIG" : String(e), reads: n.log.length }; }
}
ok("readBound passes H on: the new-form member is the coin owner's from H and AUTHOR_UNBOUND with H unnamed",
  (await viaReadBound(newForm, EV, memberId, EV)).author === honest.author && (await viaReadBound(newForm, EV, memberId, null)).code === "AUTHOR_UNBOUND");
const badH = [-1, 1.5, Number.NaN, 2 ** 53];
const bad = await Promise.all(badH.flatMap((h) => [viaReadBound({}, EV, memberId, h), authorAt({}, EV, memberId, h)]));
ok("an H that is not a height or null: ReplicaConfigError from readBound and bindServed, before anything is read",
  bad.every((r) => r.code === "CONFIG" && r.reads === 0), JSON.stringify(bad));

done("record-author");
