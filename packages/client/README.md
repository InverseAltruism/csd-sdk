# @inversealtruism/csd-client

Typed HTTP RPC client for a Compute Substrate node (or the Cairn proxy / a discovered gateway): tip, block, tx, utxos, proposals, top, domains, mempool, submit, templates.

Part of the [Compute Substrate SDK](https://github.com/InverseAltruism/csd-sdk) (L0). Zero `Buffer`, runs in Node, browsers, and MV3 service workers. Deps: `@noble/*` only.

```
npm i @inversealtruism/csd-client
```

A non-2xx answer throws an `Error` whose message names the method, the path and the status, as before, and which
carries `status` and, when the body arrives within 1 second (or the request's remaining time, if less), `body`
(`HttpErrorFields`): the first `ERROR_BODY_MAX_BYTES` (4,096) bytes as text, decoded as UTF-8, never parsed and never
logged, so a caller can tell why a node or a proxy refused a request. A body that is late or cannot be read is not
waited for further, and the error has no `body`. A 4xx is not retried, `submit` never is, and a 5xx retried within
`retries` is retried without reading its body.

A body is read under `maxResponseBytes`, by default `DEFAULT_MAX_RESPONSE_BYTES` (32 MiB, the node's JSON of the
largest block): a declared or streamed body over it is refused before it is parsed. `readCappedText(r, max,
tooLarge)` is that read for any `Response`, with the caller's own error and `max` a safe integer >= 1 (else
`RangeError`); a reader of whole node blocks elsewhere takes
`DEFAULT_MAX_RESPONSE_BYTES` with it, so every such reader carries the same blocks.

`submit` returns the node's answer as sent, `RpcSubmit`: on a refusal the node can name, `code` says which kind
(`node_price`, `min_fee`, `min_output`, `duplicate`, `conflict`). The node answers HTTP 200 with `ok: false` on a
refusal, so check `ok`.

Node 22 or later (`engines`). `parseJsonExact`, the default body parser, keeps an integer above 2^53 - 1 exact only
where `JSON.parse` hands its reviver the source text, which Node 18 and 20 lack; there such a value (a Propose's
`expires_epoch`, which the node does not bound) comes back as a rounded number, and a txid recomputed from it fails.

See the [repo README](https://github.com/InverseAltruism/csd-sdk#readme) and [examples/quickstart.mjs](https://github.com/InverseAltruism/csd-sdk/blob/master/examples/quickstart.mjs) for usage. MIT.
