// Types of pq-testnet-run.mjs for the TypeScript test (a declaration beside a .mjs is what the compiler reads, so the
// script itself stays plain JavaScript like the rest of conformance/).
import type { RpcBlock, RpcSubmit, RpcTip, RpcTxInfo, RpcUtxos } from "../packages/client/src/index.js";
import type { SlhKeyPair } from "../packages/slh/src/index.js";

export declare const MAX_TEST_TIP: number;
export declare const OLD_KEY_REFUSAL: RegExp;
export declare const PAY_N: number;

export interface RunNode {
  client: {
    tip(): Promise<RpcTip>;
    tx(id: string): Promise<RpcTxInfo>;
    blockByHash(hash: string): Promise<RpcBlock>;
    utxos(addr: string): Promise<RpcUtxos>;
    submit(nodeJsonTx: unknown): Promise<RpcSubmit>;
  };
  /** /rules and /key/<address>, as JSON. */
  get(path: string): Promise<unknown>;
}

export interface RunConfig {
  priv: string;
  seed64: Uint8Array;
  coin: { txid: string; vout: number };
  expiry?: number;
  waitMs: number;
  pollMs: number;
}

export declare function phraseSeed(phrase: string): Uint8Array;
export declare function runKeys(priv: string, seed64: Uint8Array): { a: string; n: string; gen0: SlhKeyPair; gen1: SlhKeyPair; own: SlhKeyPair };
export declare function runSteps(node: RunNode, cfg: RunConfig, log: (line: string) => void): Promise<void>;
export declare function parseCli(argv: string[], env: Record<string, string | undefined>): RunConfig & { rpc: string };
