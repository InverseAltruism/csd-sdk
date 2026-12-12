// cairnx-core read under the rules before H: resolve(), replay() and newReplayContext() take H as null unless the
// caller names one. The pinned vectors, the corpus and the generated streams carry no fee, which resolve() takes only
// below H (CONVENTION §42); a test of the rules from H names its own H and gives fees.
import * as core from "../src/index.js";
import { replay as replayAt } from "../src/resolve.js";
import type { ResolveOptions } from "../src/index.js";

const before = <O extends ResolveOptions>(opts?: O): O | ResolveOptions => ({ pqHeight: null, ...opts });
export const resolve: typeof core.resolve = (events, tipHeight, opts) => core.resolve(events, tipHeight, before(opts));
export const replay: typeof replayAt = (events, tipHeight, opts) => replayAt(events, tipHeight, before(opts));
export const newReplayContext: typeof core.newReplayContext = (opts) => core.newReplayContext(before(opts));
/** The module as the stream helpers of conformance/ take it, with the three above. */
export const R: typeof core = { ...core, resolve, newReplayContext };
