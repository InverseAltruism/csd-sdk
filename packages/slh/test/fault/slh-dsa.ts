// The library as src/sign.ts sees it in test/check.test.ts: @noble/post-quantum's SLH-DSA-SHA2-128s with a fault the
// test switches on, one bit of each signature changed or a throw from verify. Nothing else imports this file.
import { slh_dsa_sha2_128s as real } from "@noble/post-quantum/slh-dsa.js";

/** The fault in force: `flipBit`, the bit of each signature to change (null for none); `verifyThrows`, verify throws. */
export const fault: { flipBit: number | null; verifyThrows: boolean } = { flipBit: null, verifyThrows: false };

export const slh_dsa_sha2_128s: typeof real = Object.freeze({
  ...real,
  sign: (...args: Parameters<typeof real.sign>): ReturnType<typeof real.sign> => {
    const sig = real.sign(...args);
    if (fault.flipBit !== null) sig[fault.flipBit >> 3]! ^= 1 << (fault.flipBit & 7);
    return sig;
  },
  verify: (...args: Parameters<typeof real.verify>): boolean => {
    if (fault.verifyThrows) throw new Error("a throw from the library");
    return real.verify(...args);
  },
});
