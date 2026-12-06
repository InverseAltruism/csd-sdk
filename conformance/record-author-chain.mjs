#!/usr/bin/env node
// The author rule over the whole chain: for every transaction past the coinbase of every block from `--from` to
// `--to` (chain-read.mjs: headers checked by csd-light, each body bound to its header's merkle root, each source
// transaction's txid recomputed), csd-crypto recordAuthor with H unnamed and with H at 0 against authorOf, the rule it
// replaces. Below H recordAuthor must equal authorOf everywhere (the change moves no replay); with H at 0 it equals
// authorOf wherever input 0 carries the owner's signature, which the node requires below H. Prints the counts, split
// by app payload, and exits 1 on any difference. Read-only GETs to the node.
//
//   node conformance/record-author-chain.mjs --rpc <node url> [--from 1] [--to <height>]
//   (--rpc defaults to CSD_RPC, --to to the node's tip less 48; the node is meant to be a local one)
import { isCoinbaseInput } from "../packages/codec/dist/index.js";
import { authorOf, recordAuthor } from "../packages/crypto/dist/index.js";
import { checkRange, heightArg, nodeClient, parseArgs, sourceTx, verifiedBlocks } from "./chain-read.mjs";

const USAGE = "usage: node conformance/record-author-chain.mjs --rpc <node url> [--from 1] [--to <height>]";
let opts;
try {
  opts = parseArgs(process.argv.slice(2), ["rpc", "from", "to"]);
  opts.rpc ??= process.env.CSD_RPC;
  if (!opts.rpc) throw new Error("no node: pass --rpc or set CSD_RPC");
  opts.from = heightArg(opts.from, "--from", 1);
} catch (e) { console.error(`record-author-chain: ${e.message}\n${USAGE}`); process.exit(2); }

try {
  const t0 = Date.now();
  const client = nodeClient(opts.rpc);
  const tip = await client.tip();
  const to = heightArg(opts.to, "--to", tip.height - 48);
  await checkRange(client, opts.from, to);
  const n = { blocks: 0, txs: 0, compared: 0, records: 0, authored: 0, coinbaseInput: 0, differ: 0 };
  const sample = [];
  let toHash = "";
  for await (const b of verifiedBlocks(client, opts.from, to)) {
    n.blocks++;
    toHash = b.hash.toLowerCase();
    for (const t of b.txs) {
      n.txs++;
      if (t.pos === 0) continue;
      const in0 = t.tx.inputs[0];
      if (!in0 || isCoinbaseInput(in0)) { n.coinbaseInput++; continue; }
      const src = await sourceTx(client, in0.prevTxid);
      const old = authorOf(t.tx, src.outputs[in0.vout]?.scriptPubkey);
      const below = recordAuthor(t.tx, src, { height: b.height, pqHeight: null });
      const from = recordAuthor(t.tx, src, { height: b.height, pqHeight: 0 });
      n.compared++;
      if (t.tx.app.type !== "None") n.records++;
      if (old !== null) n.authored++;
      if (below !== old || from !== old) {
        n.differ++;
        if (sample.length < 5) sample.push({ height: b.height, pos: t.pos, txid: t.txid, authorOf: old, below, from });
      }
    }
  }
  console.log(JSON.stringify({ from: opts.from, to, toHash, nodeTip: tip.height, ...n, sample, seconds: Math.round((Date.now() - t0) / 1000) }, null, 1));
  process.exit(n.differ === 0 ? 0 : 1);
} catch (e) { console.error(`record-author-chain: FAIL: ${e.message}`); process.exit(1); }
