# Changelog

## 0.1.4 (unreleased)

- `ANCHORS` gains the next four grid points: 35 entries from 32,767 to 172,031 (`0x00000000000027da4f504e5e9ee7659baf35bc1b20c20d048ea90abe49a59e52`),
  the newest chunk top at least 1,000 below the tip of 175,159. 159,743, 163,839 and 167,935 are the points between it and
  0.1.3's newest; the last two entries lie on either side of the chain's rule change at block 168,000, which changed no
  header rule but the version and the clock bound. Every 0.1.3 entry is unchanged (`test/previous-published.json` is 0.1.3's published table, read
  from the registry's tarball, and the package test requires this one to extend it). The input came from cairn's
  `bump-swapguard-cp.mjs --emit-json --target 172031` on 2026-12-31: the node, the miner and the second host's RPC proxy
  each put that hash at that height, the third routed to its primary; the generator walked the headers from the floor
  pin to it from the front door's local headers, and its `--check` passed against the second host's public headers and
  the front door's public RPC.

## 0.1.3

- `ANCHORS` gains the next grid point: 31 entries from 32,767 to 155,647 (`0x00000000000019f2342939ba0c979c6b1a1521bea3aeb77ff54e4f5a3884fb41`),
  the newest chunk top at least 1,000 below the tip of 158,558. Every 0.1.2 entry is unchanged (`test/previous-published.json`
  is 0.1.2's published table, whose tarball matched the registry's shasum, and the package test requires this one to
  extend it). The input came from cairn's `bump-swapguard-cp.mjs --emit-json --target 155647` on 2026-12-08: the node,
  the miner and the second host's RPC proxy each put that hash at that height, the third routed to its primary; the
  generator walked the headers from the floor pin to it from the front door's local headers, and its `--check` passed
  against the second host's public headers and the front door's public RPC (tip 158,658 there).

## 0.1.2

- `ANCHORS` gains the next grid point: 30 entries from 32,767 to 151,551 (`0x000000000000191f297a249d532f46413a849105441f16bb2abcbd1962eecb94`),
  the newest chunk top at least 1,000 below the tip of 152,553. Every 0.1.1 entry is unchanged (the package test holds
  0.1.1's published table in `test/previous-published.json` and requires this one to extend it). The input came from
  cairn's `bump-swapguard-cp.mjs --emit-json --target 151551` on 2026-11-29: the node, the miner and the second host's
  RPC proxy each put that hash at that height, the third routed to its primary; the generator walked the headers from
  the floor pin to it, and its `--check` passed against the node's headers and RPC and against the second host's
  public headers and RPC.

## 0.1.1

- `ANCHORS` gains the next grid point: 29 entries from 32,767 to 147,455 (`0x00000000000054b5f8b49ddafb3fdde4054e61eb4505a7ddef509038e467a0fc`),
  the newest chunk top at least 1,000 below the tip of 151,565. Every 0.1.0 entry is unchanged (the package test holds
  0.1.0's table in `test/previous-published.json` and requires this one to extend it). The input came from cairn's
  `bump-swapguard-cp.mjs --emit-json --target 147455` on 2026-11-28: the node, the miner and the second host's RPC
  proxy each put that hash at that height, the third routed to its primary; the generator walked the headers from
  the floor pin to it, and its `--check` against a headers source and the node's RPC passed.
- The package test holds cairn-wallet's shipped table as a prefix of this one (the wallet's two files as fixtures,
  unchanged), instead of equal to it: a wallet that renders its files from this table keeps every entry it has.
- `scripts/table.mjs`: the comment on the canonical text says a refresh adds one line per entry and a comma to the
  line before them.

## 0.1.0 (2026-11-22)

- `ANCHORS` (`anchors.json`): the first table is the table cairn-wallet ships, read at its commit
  `39882ed95a8064e9b2d148192967d7f12fc2b361` (the merge of its 0.3.4 release pull request, `src/core/spvanchors.ts` and
  `src/core/spvnewest.ts`): floor 29,960, the 4,096 grid, 28 entries from 32,767 to 143,359, plus the activation root at
  29,859 (the block hash the replica's recorded blocks hold). The package test holds the wallet's two files as fixtures
  and proves every value equal.
- `scripts/render-wallet.mjs` renders the wallet's two generated files from the table byte for byte.
- `scripts/generate-anchors.mjs`, the wallet's `update-spv-anchors.mjs` on the workspace's csd-light, with `--check`.
  Changes from the wallet's: the headers base is an argument or `ANCHORS_HEADERS_BASE` with no default host; `--check`
  also requires the floor and the activation root canonical at the second RPC and drops the 6,000-block bound on the
  newest entry's age (the wallet's release check keeps it); the table is `anchors.json` with explicit heights and the
  generator writes that file alone; an unknown option is refused before any read.
- The build refuses a table that fails the shape rules or is not its own canonical text.
- Not done, on purpose: no consumer switches in this release; the first publish waits for a green `anchors-check` run.
