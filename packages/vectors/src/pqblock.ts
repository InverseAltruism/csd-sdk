// The block rules of the node's post-quantum height H that a reader checks: the signature tree the coinbase carries a
// root of (the node's crypto::sig_tree_root_of, RFC 9162's Merkle Tree Hash) and the constants of the coinbase's
// signature area. The tree's values are the Certificate Transparency reference values (RFC 6962 and RFC 9162 share
// the construction), which the node's tests/pq_crypto.rs pins for its tree.

/** Eight entries and the root of the tree over the first n of them, n = 1 to 8; and the root of the empty tree. */
export const SIG_TREE_RFC9162 = {
  entries: ["0x", "0x00", "0x10", "0x2021", "0x3031", "0x40414243", "0x5051525354555657", "0x606162636465666768696a6b6c6d6e6f"],
  roots: [
    "0x6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d",
    "0xfac54203e7cc696cf0dfcb42c92a1d9dbaf70ad9e621f4bd8d98662f00e3c125",
    "0xaeb6bcfe274b70a14fb067a5e5578264db0fa9b51af5e0ba159158f329e06e77",
    "0xd37ee418976dd95753c1c73862b9398fa2a2cf9b4ff0fdfe8b30cd95209614b7",
    "0x4e3bbb1f7b478dcfe71fb631631519a3bca12c9aefca1612bfce4c13a86264d4",
    "0x76e67dadbcdf1e10e1b74ddc608abd2f98dfb16fbce75277b5232a127f2087ef",
    "0xddb89be403809e325750d3d263cd78929c2942b7942a34b77e122c9594a74c8c",
    "0x5dc9da79a70659a9ad559cb701ded9a2ab9d823aad2f4960cfe370eff4604328",
  ],
  empty: "0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
} as const;

/** The node's params: the header version from H, the clock bound from H, and the coinbase's signature area from H
 *  (height 8 bytes little-endian, version byte, 32-byte root, 256 bytes at most). */
export const PQ_BLOCK_PARAMS = { headerVersion: 2, maxTimeAheadSecs: 600, coinbaseVersion: 1, coinbaseFixedBytes: 41, coinbaseMaxBytes: 256 } as const;
