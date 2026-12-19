# @inversealtruism/csd-siwc

**Sign in with CSD:** an EIP-4361 / CAIP-122 analogue for the Compute Substrate. A relying party (RP)
asks a wallet to sign a canonical, human-readable message bound to the RP's `domain`, a single-use
`nonce`, and the chain id; the RP then verifies the signature server-side and derives the account
**only from the recovered key** (never from a client-supplied address field).

```ts
import { buildSiwcMessage, signSiwc, verifySiwc, generateNonce, rfc3339, CSD_CHAIN_MAINNET } from "@inversealtruism/csd-siwc";

// RP issues a nonce, wallet builds + signs:
const fields = { domain: "app.example", account, uri: "https://app.example/login", version: "1",
  chainId: CSD_CHAIN_MAINNET, nonce, issuedAt: rfc3339(Date.now()), expirationTime: rfc3339(Date.now() + 600_000) };
const { message, sig64, pub33 } = signSiwc(fields, priv);

// RP verifies (fail-closed). `account` is the PROVEN signer.
const r = verifySiwc({ message, sig64, pub33 }, { domain: "app.example", nonce, chainId: CSD_CHAIN_MAINNET });
if (r.ok) grantSession(r.account);
```

## With a key record (the post-quantum height)

From the fork height an address with a key record is spent only by its new SLH-DSA key, and `verifySiwc` still
passes its old curve key. `verifySiwcWithKeyRecord(input, expected)` takes the account's record from the relying
party (`expected.key = { address, commitment }`, the commitment null when the address has none), the next block's
height and H (`expected.chain = { nextHeight, pqHeight }`, H null while unnamed) and an SLH-DSA verifier
(`expected.verifySlh`, csd-slh `verifySignInDigest`; this package carries no SLH-DSA, being ESM and CommonJS on the
noble 1.x line):

```ts
import { verifySignInDigest } from "@inversealtruism/csd-slh";
const r = verifySiwcWithKeyRecord({ message, pub32, sig }, {
  domain: "app.example", nonce, chainId: CSD_CHAIN_MAINNET,
  key: { address, commitment }, chain: { nextHeight, pqHeight }, verifySlh: verifySignInDigest,
});
if (r.ok) grantSession(r.account, r.keyForm);
```

The new form (`pub32`, `sig`) is an SLH-DSA signature over the same digest under the sign-in context
(`SLH_SIGNIN_CONTEXT`, `csd/siwc/v1`, not the transaction context); its key must be the one the record commits to,
or for an address with no record the key the address is made from. The old form (`pub33`, `sig64`) is `verifySiwc`'s
check, refused from H for an address with a record (`old-key-after-fork`). When both forms are given the new form
alone decides. `keyForm` (`"old"` or `"new"`) says which key signed: until H either opens a session under the same
record, and only the old-key ones end at H.

### A relying party, both forms

A page asks the Cairn Wallet for the new form with `signInWithCsd({ nonce, newKey: true })` (cairn-sdk); a wallet
that can answers with `pub32` and `sig` in place of `pub33` and `sig64`, the message unchanged. The server reads the
account's key record that counts and the chain's tip from its indexer, then calls `verifySiwcWithKeyRecord`, which
takes either form. When the record cannot be read, an old-form sign-in is checked with `verifySiwc` as before H, and a
new-form one is refused with "try again", never taken unverified. So while the read fails, and while the indexer's tip
is behind the chain, the old key of an account with a key record still signs in. A server that would rather refuse
answers "try again" for both forms when the read fails, and locks out accounts that are not upgraded meanwhile. The
server takes the nonce out of its store before the call, which awaits the indexer. The public key is never stored or
logged. The example needs csd-siwc, csd-slh and csd-codec (the version csd-siwc depends on) installed.

`packages/siwc/examples/relying-party.mjs` in the csd-sdk repository does this over a csd-indexer's
`GET /key/<address>`, with H from csd-codec `PQ_HEIGHT`; it is not in the npm package. Its test
(`packages/slh/test/relying-party.test.ts`) runs it with real keys against an indexer on 127.0.0.1, below H and
from H:

```js
import { verifySignInDigest } from "@inversealtruism/csd-slh";
import { verifySignIn } from "./relying-party.mjs";

// After the server found the nonce in its own store and consumed it:
const r = await verifySignIn({ message, pub33, sig64, pub32, sig }, {
  domain: "app.example", nonce, indexerUrl: "http://127.0.0.1:8793", verifySlh: verifySignInDigest,
});
if (r.ok) startSession(r.account, r.keyForm);
else if (r.retry) askToTryAgain();       // the key record did not read: a new-form sign-in waits for it
else refuse(r.reason);                  // "old-key-after-fork": from H only the key that counts signs in
```

## Security model

- **Domain-separated digest:** `sha256d(tagged_hash("CSD-SIWC-v1", utf8(message)))` is disjoint from the
  tx sighash (`CSD_SIG_V1`) and the legacy login digest, so a sign-in signature can never be replayed as a
  transaction or a legacy login.
- **Canonical round-trip gate:** `verifySiwc` re-builds the parsed fields and rejects unless the bytes match,
  closing line-injection / field-smuggling. Field values reject **all** line terminators (incl. U+2028/2029/0085).
- **Time bounds:** timestamps MUST carry an explicit timezone (RFC3339 `Z`/offset; a zoneless time is rejected
  to avoid per-server-TZ divergence). `issuedAt` must be ≤ `now + futureSkew` (default 120s, tolerating normal
  NTP drift; set `futureSkewMs` to tighten/loosen) and not older than ~1h; `expirationTime` is required.
- **Nonce + audience:** single-use nonce and per-RP `domain` binding are the RP's responsibility (the library
  is stateless and binds audience via the message bytes).

Cross-language parity (digest + canonical message) is pinned by `conformance/siwc_ref.py` (a Python reference)
and `conformance/crosscheck-siwc.mjs`. License: MIT.
