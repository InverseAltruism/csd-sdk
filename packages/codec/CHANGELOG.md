# Changelog

Releases up to 0.1.21 are described in the repository's `CONSENSUS_CHANGES.md` and in the commit history.

## 0.1.24 (unreleased)

- `PQ_HEIGHT` is 168,000 and `KEY_RECORDS_FROM` 165,000, H and K as the node's release names them. A reader or builder
  that takes H or K from csd-codec when its caller gives none now applies the rules from H at 168,000 and counts key
  records from 165,000: csd-tx's builders and `selectInputs` then require a height, and csd-light, cairnx-core and
  cairnx-replica read H 168,000 where no `pqHeight` is given. No other change.

## 0.1.23 (unreleased)

- `keyRecordCommitment(tx, keyRecordsFrom)` takes K, the height key records count from, as a required second argument:
  a transaction is a key record only when its locktime is K. It returns null for every transaction while K is null,
  and throws a RangeError on a K no node names (0, or past 2^32 - 1, which no locktime holds). A caller of the
  one-argument form does not compile; pass the K the node names (`key_records_from` in its `/rules`) or null.
- New `keyRecordShapeCommitment(app)`: the commitment a payload names when it has a key record's shape, read from the
  payload alone. It says nothing about whether a transaction carrying it binds anybody.
- New `isKeyRecordsFrom(k)`: null, or a height from 1 to 2^32 - 1. `KEY_RECORDS_FROM`, once named, is such a height.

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
