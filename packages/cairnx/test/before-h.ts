// cairnx-core's source read under the rules before H through conformance/before-h.mjs: resolve(), replay() and
// newReplayContext() take H as null unless the caller names one. A test of the rules from H names its own H and gives
// fees.
import { beforeH } from "../../../conformance/before-h.mjs";
import * as core from "../src/index.js";
import { replay as replayAt } from "../src/resolve.js";

/** The module as the stream helpers of conformance/ take it, with resolve() and newReplayContext() before H. */
export const R: typeof core = beforeH(core);
export const { resolve, newReplayContext } = R;
export const { replay } = beforeH({ replay: replayAt });
