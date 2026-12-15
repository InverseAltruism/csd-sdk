// cairnx-core read under the rules before H, for the tests, the generators and the seal: the module given, with
// resolve(), replay() and newReplayContext() (each where the module has one) taking H as null unless the caller names
// one. The pinned vectors, the corpus, the generated streams and the generators' fixtures carry no fee, which resolve()
// takes only below H (CONVENTION §42); a reader of the rules from H names its own H and gives fees.

/** @param {{ pqHeight?: unknown } | undefined} opts An H left undefined is not named: it reads as null too. */
const before = (opts) => ({ ...opts, pqHeight: opts?.pqHeight === undefined ? null : opts.pqHeight });

/**
 * `mod` (cairnx-core's root module, from src or dist, or an object holding its replay()) with the three read before H;
 * every other member as it is. A module without one of the three gets none.
 * @template {object} M
 * @param {M} mod
 * @returns {M}
 */
export function beforeH(mod) {
  const m = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (mod));
  /** @type {Record<string, unknown>} */
  const out = { ...m };
  for (const name of ["resolve", "replay"]) {
    const f = m[name];
    if (typeof f === "function") out[name] = (/** @type {unknown} */ events, /** @type {unknown} */ tip, /** @type {object | undefined} */ opts) => f(events, tip, before(opts));
  }
  const ctx = m.newReplayContext;
  if (typeof ctx === "function") out.newReplayContext = (/** @type {object | undefined} */ opts) => ctx(before(opts));
  return /** @type {M} */ (/** @type {unknown} */ (out));
}
