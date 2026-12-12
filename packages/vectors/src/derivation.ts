// The derivation of SLH-DSA-SHA2-128s keys from a BIP-39 seed (csd-slh deriveSecret, signingSeed, deriveKey), frozen on
// 2026-12-07: the vectors of the frozen derivation note's Python generator, which conformance/derive_ref.py (the same
// functions, with its own key generation) reproduces value for value. `seed64` is the BIP-39 seed of the phrase and the passphrase (PBKDF2-HMAC-SHA512,
// 2,048 rounds, NFKD); the first phrase also carries each key's public key, its commitment and, for kind 1, its new
// address. Two seeds are published values: BIP-39's own vector (legal winner with TREZOR) and ERC-8499's `S` (abandon
// x 23 art). Nothing here is on chain and every phrase is public: no key below may ever hold a coin.

/** Which key of a seed: kind 1, the new address of `index`; kind 2, generation `generation` of a 20-byte address. */
export type KeyDerivationSlot =
  | { kind: 1; index: number }
  | { kind: 2; address: string; generation: number };

export interface KeyDerivationCase {
  slot: KeyDerivationSlot;
  /** Stage 1, HKDF-SHA512 under "csd.secret/v1". */
  secret32: string;
  /** Stage 2, upstream Doorway's HKDF-SHA256: SK.seed || SK.prf || PK.seed. */
  seed48: string;
  pub32?: string;
  commitment?: string;
  newAddress?: string;
}

export interface KeyDerivationPhrase { mnemonic: string; passphrase: string; seed64: string; cases: readonly KeyDerivationCase[] }

export const KEY_DERIVATION_PHRASES: readonly KeyDerivationPhrase[] = [
  {
    mnemonic: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    passphrase: "",
    seed64: "0x5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4",
    cases: [
      { slot: { kind: 1, index: 0 }, secret32: "0x262994db215f7616ca8b265b666430a78d6676ecf885b556447c0e66733b4c71", seed48: "0xeee4e2c16c7f5c6b735056590e42cc8fef0a041904c7026a356dd59f89cb8d510228272b009c31af10904dbd4df54556", pub32: "0x0228272b009c31af10904dbd4df545567d136489c0a7da97aadeed8f93b7e59d", commitment: "0x729c33170c4f1c223743bffd49f46f4c0aac710c72a616c7bc8268eb86ee99e1", newAddress: "0xc5740e18490e6bba828764256dad93507ac75ff2" },
      { slot: { kind: 1, index: 1 }, secret32: "0x7e5b5271aaaee8aa6752dcda09c4a3158dd409acd6bd63ba8073816811361941", seed48: "0xecace043a0de535db14f35eca90344aff404bd677a451b1d692a2066ae55d50c4faf6be57fd521e89adc65539aa1fdd5", pub32: "0x4faf6be57fd521e89adc65539aa1fdd50b0e090a9fcd49779424cc574bcd1613", commitment: "0x7d44d74768c6baf07d5d793c2549edc16e86fbdb2c1bdd3c258c3cf03cc0d125", newAddress: "0x5d30c49fef874eff09c2439ce5903e177a616f8e" },
      { slot: { kind: 1, index: 16909060 }, secret32: "0x538c6dabb9c73103e8924f6c13357c6921d5c4788bf457ab3af6bdce13e6d9b5", seed48: "0x5668ed43a4acca07ea01794f56564996773dff5a5f67ac7e4dedd93c45c8b915fe4cce900fa50eb5c6b781835a43ef62", pub32: "0xfe4cce900fa50eb5c6b781835a43ef62c2578ac918bc479bb7715eea58f29347", commitment: "0x262a3a32f08ecc1040eb1ca25082402138ff9d14b73ac7661a6d6a52a934a1be", newAddress: "0x8c9c598dc0233a0a98ac31b23310ee87ff2d9bfb" },
      { slot: { kind: 1, index: 4294967295 }, secret32: "0x78e1f576e3d9b8b3e5859dd6f3f92b492667b845f06ad5bd59d9918519c7fe38", seed48: "0x26cc5176e1882cae90d8912e42df830c7a41a6d93a81a9b4bfadfe7b979403a934b1d5c3fdd29cb42904b14368ff9837", pub32: "0x34b1d5c3fdd29cb42904b14368ff983733377c5b509fecf02335664e6aff3577", commitment: "0x943707f3f476056367296f11fe07ba585872d520f83744a627aef0f168ad5831", newAddress: "0x92b8dc1251952c0fca464426d0da430506724ab0" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd6", generation: 0 }, secret32: "0x052abb9014b4c80f78488f9332f8f9b600a18fb2f8f5c51908e7fb083f338eef", seed48: "0x01d88363b09b9796b2f3c259f06f0c26f3cec20cd12d281b1af1b995a917674a711cb95b255dc2327ece81f569194755", pub32: "0x711cb95b255dc2327ece81f5691947555532764ff42b6b310476edd2c0662e37", commitment: "0x53fe91d5a5b644b734f226e6dd8121dc95ca0338bdef948cbb1730ac0226bdf4" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd6", generation: 1 }, secret32: "0xdb9a43674b168ea607c73832d4f535b2d6727fa473ca9dea718e90c294ed6059", seed48: "0xa26ab0a69044dadaf1b53e1de04658c843a4fc04a29060f4e2f7c0e43b3e14f5b892907a399adba075357f36c254dc7b", pub32: "0xb892907a399adba075357f36c254dc7bbe0b00f85003d378189605338ec81c82", commitment: "0xdbbb78da92fa0887592108bff0477354b0fc67e1fe93be94ae382a436f7dc209" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd6", generation: 84281096 }, secret32: "0xf78dbe4a6c8322e4300484977afaf85750d3e3f140ebe65f66776ff58416c638", seed48: "0xe6a35768a325adc080f6868681272cf20e28ed52cfd2a98c7aab7b893660943b5b0303d0ad644ebe39c43bd92cf0ad92", pub32: "0x5b0303d0ad644ebe39c43bd92cf0ad924650240acd4d3fb398425d5222a61436", commitment: "0x9aa7e583982333bc54b03b58cdf0ed102e6331405ceb9138359fb3823641a160" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd7", generation: 0 }, secret32: "0x266e34eed36f4a583fbfc57107b289f917895aa5ef23beab68d0bca24b62de0c", seed48: "0x609002be3af65d6bae042cab6a0c537da902828188e2a73b20a2433f9fe74d64430c590f457e6655478b133dba633b1e", pub32: "0x430c590f457e6655478b133dba633b1eda96acb06656cd99832b1c1b2e29fc71", commitment: "0x9649178b0ba75f41596ce9438b0ddfa5d6174445fef335013526ebf39cad8ae8" },
      { slot: { kind: 2, address: "0xff00ee11dd22cc33bb44aa5599668877f00f1e2d", generation: 0 }, secret32: "0xa0ed1dd918be33842bff05a7845fa42d1cf151e20b1f1f99c0cbafd1bf371350", seed48: "0xfa11691d008bb176a3fb12f4ea38f73e897301c5d55c9b600fe6c1b8197aad16d8761ce72f2f84fe829e416ae87dc323", pub32: "0xd8761ce72f2f84fe829e416ae87dc323a7dc4aeba1aca92d2b74bcf19e0c3790", commitment: "0xcfd533a161358794aefac283edcda2a1d5177e2900a6bafe44b69959c23aac92" },
      { slot: { kind: 2, address: "0xff00ee11dd22cc33bb44aa5599668877f00f1e2d", generation: 4294967295 }, secret32: "0xd32e8ff91fc5d2534c1d9b29f775d2daae2ce27dae7692c21698e8c36d0ed7c0", seed48: "0x32e364ce7bb0763a31ca9340ab7331f7eee516413e387bccf79ad628559014d9bed44647d5e3c7c37798c985cc6ade39", pub32: "0xbed44647d5e3c7c37798c985cc6ade39edc5eade3a47211b4fb078716171f25c", commitment: "0x199016209f21cc3a463c9afa55b956833ed22bf612e87eb77c849b948e943a4c" },
    ],
  },
  {
    mnemonic: "legal winner thank year wave sausage worth useful legal winner thank yellow",
    passphrase: "TREZOR",
    seed64: "0x2e8905819b8723fe2c1d161860e5ee1830318dbf49a83bd451cfb8440c28bd6fa457fe1296106559a3c80937a1c1069be3a3a5bd381ee6260e8d9739fce1f607",
    cases: [
      { slot: { kind: 1, index: 0 }, secret32: "0x7e95cd2544a41a972b644452f6a002d9bddbb96a4b3ab23bdf6a71bad070716d", seed48: "0x9b3ccb92bc2893512be087f63de8d7a490ae802835f64ad09b6700e90f69349ca7f2de001255991cfa8c8432da413989" },
      { slot: { kind: 1, index: 1 }, secret32: "0x58ac735cf83417784a8d32f5ad598ab672aea31ee894be4a03e196d59ac60d12", seed48: "0x8fd25e3f019ca3ab0e093b099ee60b42f1f0160f9c6ac06505409e8b844b288f1e441fdb0b4ae1c41e9e27f8519028f7" },
      { slot: { kind: 1, index: 16909060 }, secret32: "0xa1374b7273d302bb3803ae806d975ca15d0a020ac274d1452f3526388e92c071", seed48: "0x3f0ca2cf2a08bfacb75f56dc0836ef5fa7e74352b1db91379bb370698c9475a1e5ab110fce368c80fadc4e4ed2cbe688" },
      { slot: { kind: 1, index: 4294967295 }, secret32: "0xa511f68a25b8b030b671814d3601958577aa03f2ac35144de04d5cf2bf98e8ff", seed48: "0x1cef7cb27aefb705d6daeff494fe0a4adad92fd199de9d5e4b0654e8a5582f972e5107f064ad93dd1d052cb84cf1a5a6" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd6", generation: 0 }, secret32: "0x853c283f68687d180669127f74674eac5f7f94e95de22d9b09a98e13571ffbf2", seed48: "0x90a3a59a68d79924fba001facf617db5a5a09c2bc9c5e087f424bc4762aa00966fba931f5c6d6b3122655438e5524482" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd6", generation: 1 }, secret32: "0x7b23dc5402fccbaf65e55482c347602c1d20690f2c72a7415911784123578bd9", seed48: "0xe6644d583ce03fcaa9a64eb97bd1c76cee08961cdeda23b4daaf48b543c9c42e1cc7282a881e7210299545a90d42b0f8" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd6", generation: 84281096 }, secret32: "0x4b4779c61c19d1f589eb176fd85eee95d3121527961b183952c9153eb007e257", seed48: "0xf887507b5a048ab59cc44dff8d8aaaa0f0ecea7d3f9dbbe996cfbd8c8050210546983cf5bb01f710e5264cf08f7cfa2c" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd7", generation: 0 }, secret32: "0x01080270434909e5621afdcaab3ed3d57d0c8b0b79faa0eb8f9cb10733ff00a9", seed48: "0x0ca6981bb9f2cd28e592b275385b4cd9a039338794e842a9c7b97c0868bff0e52a19a00ea765f10f5ba195e4de576c0e" },
      { slot: { kind: 2, address: "0xff00ee11dd22cc33bb44aa5599668877f00f1e2d", generation: 0 }, secret32: "0xec3983d3a187ac5b42153ee2188bc46bb593f656c8cb77e2a505fe6e9d047900", seed48: "0x57d614d7d8a5fc8619f3c13333b23ec9e48cef198bac5c11c808c23c4ea7699f9644c9b0be3081f134e7b03f8ed2aaff" },
      { slot: { kind: 2, address: "0xff00ee11dd22cc33bb44aa5599668877f00f1e2d", generation: 4294967295 }, secret32: "0x5d97c1580126357788b3955de3a90251a773249c098f0bae803844bb41bb8a54", seed48: "0xa7154cf4bc071c85e106f2c186c0f2b95b056bc28f1223de7fb6acea06b5212bbe5dfeb4be74988660c0659f54305c5e" },
    ],
  },
  {
    mnemonic: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
    passphrase: "",
    seed64: "0x408b285c123836004f4b8842c89324c1f01382450c0d439af345ba7fc49acf705489c6fc77dbd4e3dc1dd8cc6bc9f043db8ada1e243c4a0eafb290d399480840",
    cases: [
      { slot: { kind: 1, index: 0 }, secret32: "0x0c53d22810c0cd2dc7f9e61ee260bb45bb54b3215774359fd29569f3e60616f9", seed48: "0xbcf460b7432ab21611f1550486fc54fba3bf997560d8c39a81db9bc16aa5f51b648f61e1fab9b1f56855f05a2873828c" },
      { slot: { kind: 1, index: 1 }, secret32: "0x5c7327c2fe76f27f1b144ef1f39070241760db5a0dcae429a6a8f169073481ac", seed48: "0x15c0429c48a39364c949340f5c078bff982fe0da73284225250a27600457c4cafe750aea3bf01c7d58f565ac837fedb8" },
      { slot: { kind: 1, index: 16909060 }, secret32: "0xc105f2061d7cf1c598ded8db12fea860d53ace74f61d167bd0a657f07e862077", seed48: "0x79ef310f3f805a32735bb0fd5096b94d9d63036cb413ff0d96aca5ea56e219f72bcfea5fb91038fba5e651ac6596d399" },
      { slot: { kind: 1, index: 4294967295 }, secret32: "0xaa8ddfff8d991d445c3e185f711946dc2047b7ac626eb53b03811d719f740c59", seed48: "0xeb5d49e6130788f092bcd03eceb3fceb25c7f7841f32ebc2e1d60c0b90ea8e8232bea6c047572f20f8f2d0611b91182e" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd6", generation: 0 }, secret32: "0x80cc55d33a5a3cd8513c6efbc6df3c3e9f8d6a436d5e5903499eebecc87721f2", seed48: "0x79f4b53c10cee5d6b623df5e6ae543b7bb535d7f93498fae4b4e0081ebffd9df08d387eda7b39656f331739fed56c828" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd6", generation: 1 }, secret32: "0xca6d67e9b622efeccea66ce3e835089ae4765b8b0a4ff1ede4abab4c8c5a984a", seed48: "0xb84b074be3e4462f914c46c9022b88ec6ba595e975365bc6d20a5c834d679f0362eb46779acadba0159d1fd19fe9fe7e" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd6", generation: 84281096 }, secret32: "0x08af63971d46232da398702f07cd696564002e41862109d5daedd30eb9a4639b", seed48: "0x7f62a144e30f054d264b5874c1e44e50520f12d43b633b7e288fb453a4894e268af1370580d5e229608770731826bd62" },
      { slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd7", generation: 0 }, secret32: "0xaaf5c934d42ce161f32d05a70f4ed7c91b737a0b270d92d0d595fd7003f41b2c", seed48: "0x4d56527704806debac65710837f3f52c99029d9fab03a1d4281cb6b79bd30f5d8c3cea99050209e485e60480045a3020" },
      { slot: { kind: 2, address: "0xff00ee11dd22cc33bb44aa5599668877f00f1e2d", generation: 0 }, secret32: "0x1522a17ed2efd075c7a767fd316df377a29b479c2b7345cd6c04b169401a56fc", seed48: "0x93cad8f976e1933f91bdf5a817f1395dcc6189b2137023d69bf1d71a8b470dc686ad91fef2018a1be17a8ac01b623a28" },
      { slot: { kind: 2, address: "0xff00ee11dd22cc33bb44aa5599668877f00f1e2d", generation: 4294967295 }, secret32: "0x0cd05e52e4855954884e12455589dd396f05f9dfa98786a9fe206e3a0c8def21", seed48: "0x52d82cf2260172b96415c579cc8e9a0787b1d3c5662833a73d1578992ceb97040929f0fc9b7492fc091394467f084feb" },
    ],
  },
];

/** Stage 2 alone, upstream Doorway's frozen test value: the secret 0x5a x 32 gives this seed and this public key. */
export const KEY_DERIVATION_DOORWAY = {
  secret32: "0x" + "5a".repeat(32),
  seed48: "0x6940a6f2b80b1ca12bda04b4ae74276092e5bec92192eeb4e5e94e6d443bbd7646d1d11f71567c4cbb8ae6eac920d9ab",
  pub32: "0x46d1d11f71567c4cbb8ae6eac920d9abafd8a612e3a1dff0925f7b8a64071698",
} as const;

/** The passphrase is taken as given (NFKD, no trimming or case change): the NFC and NFD spellings of `caf\u00e9` give one
 *  seed, and spaces and case are kept. Both seeds are of the first phrase. */
export const KEY_DERIVATION_PASSPHRASES: readonly { passphrase: string; same: readonly string[]; seed64: string }[] = [
  { passphrase: "caf\u00e9", same: ["cafe\u0301"], seed64: "0xaf8bbd2566df7b69d926f2b09dfdbd75db6c994a3399b2cc65f928d63e3fd4e61218ee0d15f8c810be4d45e66d47b43c15a5cc753976b1666912377ff7ae9818" },
  { passphrase: " My  Pass ", same: [], seed64: "0x849933ab0809b28e0fd8af5911c782013d8f0eea532ee5b955e2585f78d3b017311dcc29b90085b9e08ee5b95dfc56135e664f36a58b26344f7b9e8aa5b93af5" },
];

/** One whole binding with a derived key, in the historical locktime-0 fixture of a network where key records counted from
 *  block 0 (supported rules refuse K = 0, csd-codec isKeyRecordsFrom): the first phrase's kind-2
 *  key, generation 0, of the old address of the key-record vectors' section 3 (its test key 0x00..01), bound by that
 *  section's transaction shape with this key's commitment, whose locktime is 0, so under supported rules it is no key record; then this key's deterministic FIPS 205 signature under `csd/tx/v1` over the record's digest, which pins
 *  SK.prf (no public key shows it). The public keys of every case above and this signature were made identically by
 *  @noble/post-quantum 0.7.1 and by the node's fips205 0.5.0 on 2026-12-07. */
export const KEY_DERIVATION_BINDING = {
  phrase: 0,
  slot: { kind: 2, address: "0x751e76e8199196d454941c45d1b3a323f1433bd6", generation: 0 } as KeyDerivationSlot,
  pub32: "0x711cb95b255dc2327ece81f5691947555532764ff42b6b310476edd2c0662e37",
  commitment: "0x53fe91d5a5b644b734f226e6dd8121dc95ca0338bdef948cbb1730ac0226bdf4",
  txid: "0x29790fd2880e8ea253e6360dbc53a7d5535837126c149b81f70f73840a26b2a3",
  sighash: "0x8e78a040bce9b5068988c2af57673666fbf998d96e639dc4841d2377988e4ab6",
  scriptSig: "0x4051aeff19a9ca2f19d8f0c221dd9cfa915530fa674b2c8887840b4d4a03e445193ba14ed2f94b0f8d52d9e231ec1e4c0dc11791790e3ecb0e139a1c6e2766f651210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  bytes: "0x01000000010000000000000011111111111111111111111111111111111111111111111111111111111111110000000063000000000000004051aeff19a9ca2f19d8f0c221dd9cfa915530fa674b2c8887840b4d4a03e445193ba14ed2f94b0f8d52d9e231ec1e4c0dc11791790e3ecb0e139a1c6e2766f651210279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f817980100000000000000c068780400000000751e76e8199196d454941c45d1b3a323f1433bd6000000000100000007000000000000006373642e6b657953fe91d5a5b644b734f226e6dd8121dc95ca0338bdef948cbb1730ac0226bdf41100000000000000736c682d6473612d736861322d313238738096980000000000",
  sigFirst16: "0xae6b180e718ff324d1815a7a05d41076",
  sigSha256: "0xdab32fef23ba620db388a3bf8d0530fb970edbc08403e6501c4431e201f392b4",
  areaSha256: "0xa6381337a831695a0e2f878ce9807d45bb8b681a07cafc431ec95c12d67d0f1b",
} as const;
