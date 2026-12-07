// Reads lines "<seed48 hex> <digest32 hex> <context>" on stdin and prints, per line, "<pub32 hex> <sig sha256 hex>
// <sig first 16 bytes hex>": fips205 0.5.0's key from the 48 bytes (keygen_from_seed, SK.seed, SK.prf, PK.seed) and
// its deterministic FIPS 205 signature (hedged = false) of the digest under the context, checked by its own verifier.
use fips205::slh_dsa_sha2_128s as slh;
use fips205::traits::{KeyGen, SerDes, Signer, Verifier};
use sha2::{Digest, Sha256};
use std::io::BufRead;

// The deterministic variant draws no randomness; any draw is a bug, so it stops the run.
struct NoRng;
impl rand_core::RngCore for NoRng {
    fn next_u32(&mut self) -> u32 { panic!("randomness drawn by a deterministic signature") }
    fn next_u64(&mut self) -> u64 { panic!("randomness drawn by a deterministic signature") }
    fn fill_bytes(&mut self, _: &mut [u8]) { panic!("randomness drawn by a deterministic signature") }
    fn try_fill_bytes(&mut self, _: &mut [u8]) -> Result<(), rand_core::Error> { panic!("randomness drawn by a deterministic signature") }
}
impl rand_core::CryptoRng for NoRng {}

fn main() {
    for line in std::io::stdin().lock().lines() {
        let line = line.expect("stdin");
        let f: Vec<&str> = line.split(' ').collect();
        assert_eq!(f.len(), 3, "three fields a line");
        let seed = hex::decode(f[0]).expect("seed hex");
        let digest = hex::decode(f[1]).expect("digest hex");
        assert_eq!((seed.len(), digest.len()), (48, 32), "48-byte seed, 32-byte digest");
        let ctx = f[2].as_bytes();
        let part = |i: usize| -> [u8; 16] { let mut p = [0u8; 16]; p.copy_from_slice(&seed[i * 16..(i + 1) * 16]); p };
        let (pk, sk) = slh::KG::keygen_from_seed(&part(0), &part(1), &part(2));
        let sig = sk.try_sign_with_rng(&mut NoRng, &digest, ctx, false).expect("sign");
        assert!(pk.verify(&digest, &sig, ctx), "fips205 verifies its own signature");
        println!("{} {} {}", hex::encode(pk.into_bytes()), hex::encode(Sha256::digest(sig)), hex::encode(&sig[..16]));
    }
}
