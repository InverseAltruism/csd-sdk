# Changelog

## 0.1.0

- First version, unreleased. `slhKeygen` (48 bytes to the SLH-DSA-SHA2-128s key pair), `signTxDigest` (pure FIPS 205
  under `csd/tx/v1`, hedged) and `verifyTxDigest` (the node's verify rule), and the signature areas: `newSigArea`,
  `SAME_SIG_AREA` and `parseSigArea`. ESM only, over `@noble/post-quantum` and its noble 2.x line.
