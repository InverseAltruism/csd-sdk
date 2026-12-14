// hostedBlocks: complete blocks from our front door's /api/blocks, bound to headers from a root that does not trust
// that server (design section 2): an anchor, from which the source verifies the headers itself (anchor-root.ts), or
// the caller's VerifiedHeaders (roots.ts). A step reads the server's /api/rpc/tip, which only says how far to try
// to read, lets the root settle the cursor (a reorg, a refusal or how far to read), then reads pages from cursor + 1
// while the budget lasts (always one). A page is the route's whole aligned 64 when all of it lies at or below that
// height, so every reader asks the same URLs and an edge cache can serve them; the part below the cursor is
// dropped. With `maxBlocks` of 64 or more a step that spans pages ends on a page's last block, so no page is read
// twice; with fewer a page is read once per step that needs it. Every /api/blocks answer, a page or one block, is read
// under csd-client's DEFAULT_MAX_RESPONSE_BYTES, the cap of whole node blocks. A server that pages by bytes may serve
// fewer blocks than asked, from the start asked: the next request asks as many as that answer served, and one block
// after a page over the cap, which is not read again (an aligned page not asked whole again), and after any other
// failed read of more than one block but a rate limit (a refused fetch, a timeout, an answer not 200 that asks no
// wait), which ends the step as any failed read does; each request whose full width was served, verified and bound
// doubles the next, back up to the whole page. Each page's headers go to the root, then each block is bound and its events made as
// block-read.ts does it, with the source transactions this source has read kept across steps (keptSources). A page
// the root or the binding refuses is read once more past caches (http.ts) from the first block not bound, since an
// edge may hold a page marked immutable that a deeper reorg replaced; only that second answer is refused. A failure
// after blocks are bound ends the step before the failing block, keeping them; blocks bound earlier in the step that
// the root no longer holds (it adopted a branch below them) are dropped, and a step they empty returns the root's
// rollback. A rollback the root is owed is returned before the server is read. The step's tip is the root's
// (types.ts, TipView); the server's height is `reach`. The root's header window, where it keeps one, goes to the loop
// and back through the source (types.ts, Source).
import { DEFAULT_MAX_RESPONSE_BYTES } from "@inversealtruism/csd-client";
import { PQ_HEIGHT } from "@inversealtruism/csd-codec";
import { anchorRoot } from "./anchor-root.js";
import { checkBasis } from "./basis.js";
import { bindServed, eventsOf, headerOf, keptSources, memberPick, pickOf, readHead, type Served } from "./block-read.js";
import { cannotOf, ReplicaConfigError, SourceError } from "./errors.js";
import { httpSessions, OverCap, servedWrong, twice, type HttpOptions, type Session } from "./http.js";
import { serverBase } from "./node-address.js";
import { callerRoot, type Root } from "./roots.js";
import { stepSofar } from "./sofar.js";
import type { BlockEvents, BlocksBasis, BlocksSource, Cursor, StepContext, Step, VerifiedHeaders } from "./types.js";

/** `origin`: the front door's base URL. `root`: a release's anchor with the window of headers held above the 45 of
 *  LWMA context (default 720), or the caller's verified headers. */
export interface HostedBlocksOptions extends HttpOptions {
  readonly origin: string;
  readonly root: { readonly kind: "anchor"; readonly anchor: Cursor; readonly window?: number } | { readonly kind: "caller"; readonly headers: VerifiedHeaders };
}
const PAGE = 64;
// A refusal that asks a wait (a 429, or an answer with a Retry-After): the size of what was asked is not its cause.
const limited = (e: unknown) => e instanceof SourceError && (e.code === "SOURCE_RATE_LIMITED" || e.retryAfterMs !== null);

// A page answer: 1 to `count` blocks ascending from `from`, fewer from a server that pages by bytes.
function pageOf(from: number, count: number) {
  return (v: unknown): Served[] => {
    const blocks = (v as { ok?: unknown; blocks?: unknown } | null)?.blocks;
    if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > count) throw new SourceError("SOURCE_MALFORMED", `the page from ${from} is not 1 to ${count} blocks`);
    return blocks.map((b, i) => headerOf(b, from + i, null));
  };
}

export function hostedBlocks(o: HostedBlocksOptions): BlocksSource {
  const origin = serverBase(o.origin, "origin"), session = httpSessions(origin, o, "/api/rpc"), depth = o.root.kind === "anchor" ? o.root.window ?? 720 : 1;
  if (!Number.isSafeInteger(depth) || depth < 1) throw new ReplicaConfigError(`window: ${depth} is not a positive integer`);
  const root: Root = o.root.kind === "anchor" ? anchorRoot(o.root.anchor, depth) : callerRoot(o.root.headers);
  const basis = checkBasis({ kind: "blocks", root: root.root, bodies: origin }) as BlocksBasis, kept = keptSources();
  // How many blocks the next page asks: PAGE, what the last answer served when it was short, 1 after a page over the
  // block cap or another failed read of a page but a rate limit; twice as many once an answer of `width` blocks is
  // verified and bound, up to PAGE. `capped` holds the aligned pages whose whole answer was over the cap: none is
  // asked whole again.
  let width = PAGE;
  const capped = new Set<number>();

  async function step(s: Session, ctx: StepContext): Promise<Step> {
    const owed = root.owed(ctx);
    if (owed !== null) return owed;
    const server = await readHead(s, "the server"), go = await root.begin(s, ctx, server);
    if ("kind" in go) return go;
    const at = ctx.cursor, from = (at?.height ?? ctx.rule.activationHeight - 1) + 1, most = from + Math.max(1, ctx.budget.maxBlocks) - 1;
    const page0 = most - (most % PAGE), to = Math.min(go.to, most % PAGE !== PAGE - 1 && page0 > from ? page0 - 1 : most);
    const sofar = stepSofar(ctx.sofar), blocks: BlockEvents[] = [];
    // Drops the blocks bound in this step that the root no longer holds; true when it dropped any.
    const prune = async () => {
      const before = blocks.length;
      while (blocks.length > 0 && (await root.hashAt(blocks.at(-1)!.height)) !== blocks.at(-1)!.hash) blocks.pop();
      return blocks.length < before;
    };
    let prev = at?.hash ?? null, stop = false;
    // Each pass asks one page (read again once past caches when what it served is refused). Past the first, the step's
    // budget bounds every pass: a pass that binds nothing still spends a request.
    for (let p = from, pass = 0; p <= to && !stop; pass++) {
      if (pass > 0 && (s.requests() >= ctx.budget.maxRequests || ctx.now() >= ctx.budget.deadlineAt)) {
        if (blocks.length > 0) break;
        throw new SourceError("SOURCE_UNAVAILABLE", `no block from ${p} was bound within the step's budget`, null, ctx.now() >= ctx.budget.deadlineAt);
      }
      for (let fresh = false; ; fresh = true) {
        // The read past caches starts at the first block not bound; width only shrinks within a pass, so it is never
        // wider than the first.
        const a = p - (p % PAGE), whole = width === PAGE && !capped.has(a) && a + PAGE - 1 <= server.height, end = Math.min(a + PAGE - 1, to);
        const lo = whole ? a : p, n = whole ? PAGE : Math.min(width, end - p + 1);
        let over = false, unread = false;
        try {
          const answer = await s.json(`/api/blocks/${lo}/${n}`, fresh, DEFAULT_MAX_RESPONSE_BYTES).catch((e: unknown) => { unread = true; over = e instanceof OverCap; throw e; });
          const page = pageOf(lo, n)(answer), rows = page.filter((r) => r.height >= p && r.height <= end);
          // A short answer sets the next width at once, so an answer that ends below p is followed by one from p.
          if (page.length < n) width = page.length;
          const v = await root.check(s, ctx, server, rows, fresh), cut = await prune();
          if ("kind" in v || cut) {
            const back = "kind" in v ? v : root.owed(ctx);
            if (blocks.length === 0 && back !== null) return back;
            stop = true;
            break;
          }
          for (const r of rows.slice(0, v.verified)) {
            if (prev !== null && r.header.prev.toLowerCase() !== prev) throw new SourceError("BRANCH_MOVED", `block ${r.height} does not link to ${prev}`);
            const b = await bindServed(s, r, memberPick(r.height, sofar.view, ctx.rule), PQ_HEIGHT, kept), events = eventsOf(b, sofar.view, ctx.rule);
            sofar.add(events);
            blocks.push({ height: b.height, hash: b.hash, events });
            prev = b.hash;
            p = b.height + 1;
          }
          if (v.error !== null) throw v.error;
          if (page.length === width && n === width) width = Math.min(PAGE, 2 * width);
          break;
        } catch (e) {
          if (ctx.signal.aborted) throw e;
          if (over && n > 1) {
            if (whole) capped.add(a);
            width = 1;
            break;
          }
          if (!fresh && servedWrong(e)) continue;
          if (unread && n > 1 && !limited(e)) width = 1;
          if (blocks.length === 0) throw e;
          stop = true;
          break;
        }
      }
    }
    const last = blocks.at(-1), tip = root.tipView()!;
    return last === undefined ? { kind: "idle", tip } : { kind: "blocks", blocks, cursor: { height: last.height, hash: last.hash! }, tip, reach: go.to };
  }

  return {
    basis,
    floor: null,
    async next(ctx) {
      try {
        const st = await step(session(ctx.signal), ctx);
        ctx.signal.throwIfAborted();
        return st;
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        return cannotOf(e);
      }
    },
    tip: (signal) => root.tip(signal),
    ...(root.windowAt === undefined || root.restoreWindow === undefined ? {} : { windowAt: root.windowAt, restoreWindow: root.restoreWindow }),
    async block(height, b) {
      const s = session(b.signal), hash = await root.hashAt(height);
      if (hash === null) throw new SourceError("SOURCE_UNAVAILABLE", `no verified header is held at ${height}`);
      return twice(s, `/api/blocks/${height}/1`, (v) => {
        const [x] = pageOf(height, 1)(v);
        if (x!.hash !== hash) throw new SourceError("HEADER_INVALID", `the block served at ${height} is not the verified one`);
        if (b.prev !== null && x!.header.prev.toLowerCase() !== b.prev) throw new SourceError("BRANCH_MOVED", `block ${height} does not link to ${b.prev}`);
        return bindServed(s, x!, pickOf(b.authors, b.rule), PQ_HEIGHT, kept);
      }, DEFAULT_MAX_RESPONSE_BYTES);
    },
  };
}
