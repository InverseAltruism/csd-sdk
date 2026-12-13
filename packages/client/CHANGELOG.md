# Changelog

Releases up to 0.1.23 are described in the repository's `CONSENSUS_CHANGES.md` and in the commit history.

## 0.1.28 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.24, which names H 168,000 and K 165,000. No csd-client source change.

## 0.1.27 (unreleased)

- `RpcSubmit.code`'s description lists `old_key`, the code a node sends for an old-form signature spending a coin of an
  address bound to a new key, and says a node may send codes not listed, which a caller reads as a refusal without a
  code. Documentation in the types only; no code change.

## 0.1.26 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.23. No csd-client source change.

## 0.1.25 (unreleased)

- `readCappedText(r, max, tooLarge)`, the client's capped body read, is exported: a declared length or a streamed body
  over `max` is refused with the caller's own error, and the body is cancelled, which a declared length over the cap
  did not do before. Every reader of whole node blocks takes `DEFAULT_MAX_RESPONSE_BYTES`; cairnx-replica's open server
  now relays node answers under it. A `max` that is not a safe integer >= 1 throws `RangeError` before the body is
  read (NaN compared false and lifted the cap); `CsdClient` passes its `maxResponseBytes` as a whole count from 1 to
  2^53 - 1, which reads every body as before. The client's own refusals and messages are unchanged.

## 0.1.24 (unreleased)

- `RpcSubmit` gains `code?: string`, the kind of refusal the node names on `/tx/submit` (`node_price`, `min_fee`,
  `min_output`, `duplicate`, `conflict`), passed through as the node sends it. `submit` already returned the node's
  answer whole; the field is now typed. Absent on a taken transaction and on a refusal the node names no code for.
- Pins `@inversealtruism/csd-codec` 0.1.22.
