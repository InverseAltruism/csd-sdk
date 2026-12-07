# Release and publish

How a package version reaches npm, and what the scripts on that path check. The rules a contributor must follow are in
`AGENTS.md` ("Packaging and publishing"); this file holds the mechanism behind each. The step lists for a
consensus-touching release and for a new gate or fee tier are at the bottom of `CONSENSUS_CHANGES.md`.

## What `scripts/check-lockstep.mjs` enforces

- Intra-workspace deps are `workspace:*`; pnpm rewrites them to exact versions at pack time. No caret ships, but for one
  peer (`RANGE_PEERS`): cairnx-pin uses cairnx-replica for its `Pin` type alone, so it peers on `workspace:^`, which
  pnpm packs as `^<replica version>`, and check-lockstep refuses that peer in any other form, and the form on any other
  inter-dep. A published pin must hold the workspace's replica in its range: a replica release inside the range needs
  no pin release, one outside it (0.2.0 above `^0.1.0`) does. The exit check asserts that the installed replica is
  inside the installed pin's range (`caretAllows`, `scripts/workspace.mjs`, the one rule both scripts apply).
  `test/check-lockstep.test.ts` covers this rule.
- Published pins: every package version already on npm pins the current workspace versions of its deps and of its
  exact peers (cairnx-core under cairnx-api and the replica), so a core bump needs a bump of every package that peers
  on it. `test/check-lockstep.test.ts` covers the peer case.
- Published dist: for a version already on npm, the registry tarball (sha512-verified) holds byte-identical `dist/`
  files to this tree's build, so a source change needs a version bump. It detects that accident (one version, two code
  states), not a hostile tarball crafted to extract differently under npm and not a newly published version. The
  reader in `scripts/published-dist.mjs` refuses every archive shape `pnpm pack` does not emit. It compares files, not
  a whole-tarball hash, because pnpm orders the packed package.json dependencies nondeterministically (see
  `docs/incidents/README.md`). `test/check-lockstep.test.ts` covers the compare and the integrity check on a stand-in
  registry, `test/published-dist.test.ts` the reader. `scripts/seal-differential.mjs` runs the same compare
  (`registryBind`) on each baseline it builds, so a state-neutral release is proven against the dist npm serves for
  the baseline's version; `test/published-dist.test.ts` pins that a wrong tarball fails it. On the new side the seal
  first requires the build's `CAIRNX_CORE_VERSION` to equal `packages/cairnx/package.json`'s version (freshness alone
  is an mtime); `test/seal-differential.test.ts` pins both sides. Run the seal with a short
  `TMPDIR`: its check-mode step starts the `tsx` CLI, which listens on `$TMPDIR/tsx-<uid>/<pid>.pipe`, and a Unix
  socket path longer than 107 bytes fails with `listen EINVAL`.
- Dist freshness: `dist/` is not older than `src/`, for versions not yet on npm.
- A package with a CHANGELOG.md lists it in `files`, since pnpm pack does not add it.

## The npm window (`scripts/npm-window.mjs`)

Check mode (the default, `node scripts/npm-window.mjs [--out <dir>]`) publishes nothing. It:

- lists every workspace version the HEAD commit's manifests name that is not yet on npm, each after the workspace
  packages it depends on or peers on; a package whose manifest is marked `private` is never planned, and the plan
  names it ("not published, marked private"), so a package left private by mistake shows there;
- packs each with `pnpm pack` (prepack builds dist/);
- runs the publish guard on each (`pnpm run prepublishOnly`: lockstep, the package suite, test:crosslang for
  cairnx-core);
- runs `scripts/verify-tarball.mjs` on each tarball: the manifest is the HEAD commit's package.json with `workspace:*`
  resolved to the versions HEAD's manifests name and only the scripts pnpm drops when packing removed, the
  package.json on disk has the commit's scripts exactly, every other file outside dist/ is the HEAD commit's, byte for
  byte, and every committed file a `files` entry covers is in the tarball, so an ignored, untracked or skip-worktree
  file, or a manifest rolled back on disk, fails; dist/ is the tree's build;
- writes SHA1SUMS and SHA256SUMS of the tarballs that passed verify-tarball.

Both modes also fail on a local change in the tree, on `CSD_PUBLISH_SKIP_TESTS` set, and on a HEAD that is not on
the first-parent line of `origin/master` as last fetched (`git rev-list --first-parent origin/master` lists it): a
merge commit or a direct commit on master, the tip or an older one. A commit inside a pull request merged with a
merge commit is an ancestor of `origin/master` but not on that line, and is refused: it can name the release's version
without the branch's later commits. A rebased or fast-forwarded branch's commits are on the line and are admitted, so
the check does not catch an inner commit of such a branch. A pushed topic branch is refused. So the release commit is
the commit on that line that carries the version (for a pull request merged with a merge commit, its merge commit),
or a later one.

Run mode (`--out <dir> --run --token-file <path>`) also needs a typed `publish`. It then copies each verified tarball
into its private directory, refuses before any npm call if a copy is not the bytes verify-tarball checked, runs
`npm publish` on that copy per package and compares each registry `dist.shasum` and `dist.integrity` with the digests
recorded at verification.

`test/npm-window.test.ts` pins these refusals: a local change in the tree (with real git), `CSD_PUBLISH_SKIP_TESTS`
set, a HEAD off the first-parent line (with real git, an inner commit of a branch merged with a merge commit among
them; a fast-forwarded inner commit is admitted), a failing publish guard and a failing verify-tarball each fail the
window; a private package is never planned; the script run as a command in check mode exits 1 on a failed check; a run
with a failed check never reaches the publish step, and a publish step that did not complete exits 1; a tarball that
failed verify-tarball has no digest recorded, so publishWindow refuses it whatever its caller checked; a tarball
replaced after verification is not published.

### What the window does not bind

The window binds the tarball's files, the manifests, their scripts and the workspace pins to HEAD, not the build's
inputs: dist/ is built from src/ on disk with the build tools in node_modules, and a file changed there under
skip-worktree, or a changed tool, does not show in `git status`. So the maintainer runs a window only from a fresh
worktree created at the release commit, never from a working checkout, and checks that the worktree is at that
commit before the window:

```bash
git worktree add --detach <path> <commit>
cd <path>
git rev-parse HEAD               # must print the full id of <commit>
pnpm install --frozen-lockfile --offline
pnpm -r build                    # check-lockstep refuses a package without dist/
```

npm-window does not itself check that it runs from such a worktree.

Accepted residual (owner rule, 2026-10-23: host-compromise fixes only where the chain decides): whoever can write that
worktree or the pnpm store while the window runs can change the build.

### Hooks

- `npm publish <tgz>` runs no package hook, so the prepublishOnly guard does not run on the window path; the script
  runs it.
- As a hook, `scripts/publish-guard.mjs` covers a publish from a package directory and refuses a non-pnpm client there
  (raw npm once shipped unresolved `workspace:*`; see `docs/incidents/README.md`). `test/check-lockstep.test.ts` pins
  the refusal.
- Every package's prepack runs its build, so a packed tarball carries a dist built from the tree.

### The npm token

npm tokens are not stored. The maintainer supplies a one-time token per window in a mode-600 file outside the repo;
the window script copies it into a userconfig in a private temporary directory, passes npm only that path, redacts it
from npm's output and removes the userconfig on exit. The maintainer deletes the file and revokes the token after the
window.

## csd-slh's release gate

csd-slh signs with keys that will hold coins. Its first publish waits until its code has been read independently by
models of three vendors with no high or medium finding left open; that condition is checked by the maintainer and is
not a script. Every window of it then adds three steps, each run from the release worktree:

1. `node conformance/gen-fips205-vectors.mjs --check` (needs cargo; it builds `conformance/fips205-kat` offline from
   its committed `Cargo.lock`, which must pin fips205 0.5.0 with the node's crate checksum) prints that
   `packages/vectors/src/fips205.ts` is its output. Run it after changing the node's fips205 pin or the derivation
   vectors, without `--check`, and commit the file.
2. `pnpm --filter @inversealtruism/csd-slh test` (part of the publish guard) passes, the known answers above included.
3. `CSD_UPSTREAM_PQ_FIXTURES=<compute-substrate checkout at the node release's commit>/tests/fixtures pnpm --filter
   @inversealtruism/csd-slh test:upstream` prints `ALL PASS`, not `SKIPPED`. Those files carry no licence and stay in
   the node's repo; the test only reads them.

## The replica, the pin and the anchors

`packages/replica` (cairnx-replica), `packages/pin` (cairnx-pin) and `packages/anchors` (csd-anchors) go through the
window like every other package; nothing in it is specific to them. What each release of them requires on the release
commit, besides the window's own checks:

- cairnx-replica: CI green, which runs its suite with the browser store test (a window on a host without
  `CHROME_PATH` skips that test by name) and the exit check from the packed tarballs
  (`packages/replica/scripts/exit-check.ts`: every entry imported under ESM and `require`, the packed files read for
  an em dash or a private path, the worked examples and `cairnx-replica check` against recorded answers). Its exact
  peer, cairnx-core, at the version HEAD names, is on npm already or in the same window, which orders it first.
- cairnx-pin: the generator's `--check` against a node, by the releaser, for the pin the release ships
  (`packages/pin/README.md`, "Cutting the next pin"): the build and CI prove only that the repo's data gives
  `pin.json`. Its peer, cairnx-replica, at a version inside its range, on npm already or in the same window.
- csd-anchors: data, so a refresh is a release of that package alone and each consumer takes it in its own release. A
  table is due when its newest entry is 14 days old or when a consumer's release needs one;
  `packages/anchors/README.md` ("Cutting the next table") has the steps. The window's checks read no chain data and do
  not show that an entry is on the chain, so before the window the `anchors-check` workflow (`workflow_dispatch` only)
  is run by hand with a headers source and a second RPC that the deploy host does not control, and it must be green on
  the release commit.

`publishOrder` puts each package after every workspace package it depends on or peers on, ties by name: with
cairnx-core and cairnx-api unpublished too, a window runs cairnx-core, cairnx-api, cairnx-replica, cairnx-pin,
csd-anchors (`test/npm-window.test.ts` checks the replica after the core and the csd packages it uses, the pin after
the replica, on this repo's manifests).

After the window, in this order: the window's own compare of each registry `dist.shasum` and `dist.integrity` with
the verified tarball; `node scripts/check-lockstep.mjs`, which then compares each new version's registry `dist/` with
this tree's build; the exit check on the published versions, from a checkout at the release commit:

```bash
pnpm exec tsx packages/replica/scripts/exit-check.ts --from npm
pnpm exec tsx packages/replica/scripts/exit-check.ts --from npm --live --reference https://cairn-substrate.com/trade/api \
  --origin https://cairn-substrate.com [--node http://127.0.0.1:8789] [--indexer <own csd-indexer>] [--full]
```

The first runs the offline legs on the published packages; the second the live legs it is given, each compared with
the reference. The feed leg is for one's own csd-indexer: against our front door its first sync is paced by the
request limit, about 17 minutes over the recorded capture's range alone at 300 requests a minute (the replica's README, "A csd-indexer feed") (`--full` adds the legs that read from the activation height). Then the tags `cairnx-replica-<version>`,
`cairnx-pin-<version>` and `csd-anchors-<version>` ("Release tags" below; `check-consumer-pins.mjs` reads the first).

## Release tags

After a window, the maintainer tags each published version at the release commit with an annotated tag named
`<package name without the scope>-<version>`, such as `cairnx-core-0.2.7` or `cairnx-api-0.1.0`, and a message naming
the window, as the existing tags do (`git tag -a cairnx-api-0.1.0 <commit> -m "cairnx-api-0.1.0: published <date> in the
npm window from tarballs packed at this commit by scripts/npm-window.mjs"`), then pushes it.
`scripts/check-consumer-pins.mjs` reads them: a `cairnx-core-<version>` tag to grade a lagging core pin, and a
`cairnx-api-<version>` or `cairnx-replica-<version>` tag, whose manifest must name that version, for the cairnx-core
version that package was packed against. Without the tag every consumer's check reports that version as unknown and
fails.

## Versioning

Independent versioning (strict lockstep deliberately abandoned; do not re-litigate): bump the packages you changed and
every workspace package that depends on them, because a published version keeps the exact pins it shipped with.
Numbers need not match. A devDependency pin alone (csd-vectors is one for most packages) does not require a bump:
consumers never install a package's devDependencies, and check-lockstep compares `dependencies` and
`peerDependencies` only.

Consumers pin exact versions; a lockfile never resolves two different csd-codec copies (sign with one encoding, verify
with another).

Do not republish for docs alone; docs changes ride the next real release.
