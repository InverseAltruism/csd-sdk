# Changelog

Releases up to 0.1.23 are described in the repository's `CONSENSUS_CHANGES.md` and in the commit history.

## 0.1.24 (unreleased)

- `RpcSubmit` gains `code?: string`, the kind of refusal the node names on `/tx/submit` (`node_price`, `min_fee`,
  `min_output`, `duplicate`, `conflict`), passed through as the node sends it. `submit` already returned the node's
  answer whole; the field is now typed. Absent on a taken transaction and on a refusal the node names no code for.
- Pins `@inversealtruism/csd-codec` 0.1.22.
