# Changelog

Releases up to 0.1.21 are described in the repository's `CONSENSUS_CHANGES.md` and in the commit history.

## 0.1.22 (unreleased)

- `rulesFeeFloor(bytes)`: from the fork height H the least fee the rules take for a transaction of `bytes`
  consensus bytes, the larger of `MIN_FEE_TX` and `MIN_FEE_PER_BYTE` for each byte. csd-slh's `verifyTx` reads it.
- `DEFAULT_MIN_FEE_TX` (100,000) and `DEFAULT_MIN_FEE_PER_BYTE` (10), a node's default price from H, and
  `nodeFeeFloor(bytes)`, the least fee a node at that price takes. These are no rule of the chain: an operator sets its
  own price, which the node raises to the rules' floor where it is lower, and a block carrying a cheaper transaction
  is valid.
- `MIN_FEE_PROPOSE` and `MIN_FEE_ATTEST` are documented as the rules' record floors before H only; the CairnX
  convention keeps 0.25 and 0.05 CSD at every height in cairnx-core (`CONVENTION_MIN_FEE_PROPOSE`,
  `CONVENTION_MIN_FEE_ATTEST`). Their values do not change.
