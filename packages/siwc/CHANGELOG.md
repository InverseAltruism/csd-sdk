# Changelog

## 0.1.28 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.24, which names H 168,000 and K 165,000, and `@inversealtruism/csd-crypto`
  0.1.27. No csd-siwc source change.

## 0.1.27 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.23 and `@inversealtruism/csd-crypto` 0.1.26. No csd-siwc source change.

## 0.1.26 (unreleased)

- Pins `@inversealtruism/csd-codec` 0.1.22 and `@inversealtruism/csd-crypto` 0.1.25. No csd-siwc source change.

## 0.1.25

- New `verifySiwcWithKeyRecord(input, expected)` with the types `SlhSignInVerifier`, `VerifyKeyedExpected` and
  `VerifyKeyedResult`: a sign-in checked against the account's key record. The new form is an SLH-DSA signature over
  the SIWC digest, checked by the caller's verifier (csd-slh `verifySignInDigest`), by the key the record commits to
  or, with no record, the key the address is made from; the curve form is refused from the fork height for an address
  with a record. `verifySiwc` is unchanged; its message and time checks now live in one function both call.
- Pins `@inversealtruism/csd-codec` 0.1.21 and `@inversealtruism/csd-crypto` 0.1.24.

## 0.1.24

- Pins `@inversealtruism/csd-codec` 0.1.20 and `@inversealtruism/csd-crypto` 0.1.23. No csd-siwc source change.

## 0.1.23

- Pins `@inversealtruism/csd-codec` 0.1.19 and `@inversealtruism/csd-crypto` 0.1.22. No csd-siwc source change.

## 0.1.22

- Pins `@inversealtruism/csd-crypto` 0.1.21, whose `verifyDigest` reads a signature as compact r || s only, the node's
  rule. `verifySiwc` therefore accepts a valid compact signature whose bytes are also DER-shaped (it answered
  `bad-signature` before) and refuses a 64-byte DER signature (it accepted one before). No csd-siwc source change.
