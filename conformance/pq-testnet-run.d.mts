// Types of pq-testnet-run.mjs for the TypeScript test (a declaration beside a .mjs is what the compiler reads, so the
// script itself stays plain JavaScript like the rest of conformance/).
import type { RpcBlock, RpcSubmit, RpcTip, RpcTxInfo, RpcUtxos } from "../packages/client/src/index.js";
import type { SlhKeyPair } from "../packages/slh/src/index.js";

export declare const MAX_TEST_TIP: number;
export declare const OLD_KEY_REFUSAL: RegExp;
export declare const PAY_N: number;
export declare const MIN_COIN: number;
export declare const REFUSED_PORTS: number[];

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
  /** A coin of A; without it the run waits for A's one available coin of at least MIN_COIN. */
  coin?: { txid: string; vout: number } | undefined;
  expiry?: number;
  waitMs: number;
  pollMs: number;
}

export declare function phraseSeed(phrase: string): Uint8Array;
export declare function runKeys(priv: string, seed64: Uint8Array): { a: string; n: string; gen0: SlhKeyPair; gen1: SlhKeyPair; own: SlhKeyPair };
export declare function runSteps(node: RunNode, cfg: RunConfig, log: (line: string) => void): Promise<void>;
export declare function checkTarget(rpc: string): void;
export declare function nodeOf(rpc: string): RunNode;
export declare function parseCli(argv: string[], env: Record<string, string | undefined>): RunConfig & { rpc: string };
