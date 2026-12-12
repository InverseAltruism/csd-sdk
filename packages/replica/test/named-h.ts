// Names H for this process as a release does: csd-codec's PQ_HEIGHT, which every package reads when no H is given, is
// `h` here (a module hook over csd-codec's built module). A test calls nameH before anything that loads csd-codec, so
// it imports the rest dynamically after the call, and checks PQ_HEIGHT once loaded. Node 22.15 or later
// (node:module registerHooks), as packages/slh/test/check.test.ts.
import { registerHooks } from "node:module";

// PQ_HEIGHT's declaration in the built module: null, or in a build that names H the bundler's spelling of it (161e3).
const LINE = /^var PQ_HEIGHT = [^;\n]+;$/m;

export function nameH(h: number): void {
  if (typeof registerHooks !== "function") { console.log("FAIL: node:module registerHooks is missing (Node 22.15 or later)"); process.exit(1); }
  registerHooks({
    load(url, context, next) {
      const r = next(url, context);
      if (!/\/packages\/codec\/dist\/index\.js$/.test(url)) return r;
      // Below the Node versions where tsx uses sync hooks the source arrives as bytes, not a string.
      const src = typeof r.source === "string" ? r.source : new TextDecoder().decode(r.source as Uint8Array);
      if (!LINE.test(src)) throw new Error(`nameH: csd-codec's built module does not hold "var PQ_HEIGHT = null;" or a height there`);
      return { ...r, source: src.replace(LINE, `var PQ_HEIGHT = ${h};`) };
    },
  });
}
