// Known answers made by fips205 0.5.0, the crate the Compute Substrate node pins (crate checksum
// 4a5a5dcc490a93ad15deabf0534af8b2b6e9d20e01e8066f6fcba4da7e316100, the node's Cargo.lock), written by conformance/gen-fips205-vectors.mjs: for each
// seed of KEY_DERIVATION_PHRASES, the public key from its 48 bytes and the deterministic FIPS 205 signature of `digest`
// under `context`, given by its sha256 and first 16 bytes. Values computed here with the node's library, not upstream's
// fixture files.

export const FIPS205_KAT = {
  crate: "fips205 0.5.0",
  crateChecksum: "4a5a5dcc490a93ad15deabf0534af8b2b6e9d20e01e8066f6fcba4da7e316100",
  /** sha256 of the ASCII "csd pq test digest", the digest of csd-slh's own known answers. */
  digest: "0x31d76b7f66cc145df305653ed9edcb40630379b07cec8d8724a4ce4dcada3b87",
  context: "csd/tx/v1",
  /** One row per case of KEY_DERIVATION_PHRASES[phrase].cases[index]. */
  rows: [
    { phrase: 0, index: 0, pub32: "0x0228272b009c31af10904dbd4df545567d136489c0a7da97aadeed8f93b7e59d", sigSha256: "0x733ce8f23990889a154bd75f60628a631bb3d8cbe77e82ec0395263954ceb3d7", sigFirst16: "0x85c03fc44d802cac83f12ebf91911b96" },
    { phrase: 0, index: 1, pub32: "0x4faf6be57fd521e89adc65539aa1fdd50b0e090a9fcd49779424cc574bcd1613", sigSha256: "0x77fea2d7504f89271344ac456b7aedbe9fc928ce4ba1a931139b473552315e68", sigFirst16: "0xcfdcd916ff08ff4c55fe0d48db5a3b25" },
    { phrase: 0, index: 2, pub32: "0xfe4cce900fa50eb5c6b781835a43ef62c2578ac918bc479bb7715eea58f29347", sigSha256: "0x02422dcffa326beb2c15ca78b545c47ecd0ee7a3759b318cbc01c698227a931f", sigFirst16: "0x80e87239af6f3a8f385cd00051dd8ba1" },
    { phrase: 0, index: 3, pub32: "0x34b1d5c3fdd29cb42904b14368ff983733377c5b509fecf02335664e6aff3577", sigSha256: "0xe80a521e38aa75bb65bbae4db7229800c8ad315557fbe62bf175bf5431ffcbdc", sigFirst16: "0x79321fd1bd2f2d143db58dc284e47ce1" },
    { phrase: 0, index: 4, pub32: "0x711cb95b255dc2327ece81f5691947555532764ff42b6b310476edd2c0662e37", sigSha256: "0x41e4dc868843f95dec8df89f23bcdddeaf9ee0414261e5080b32b1789506a5e1", sigFirst16: "0x3dc7a12e80a5c5ff46ebd4968ac0aea7" },
    { phrase: 0, index: 5, pub32: "0xb892907a399adba075357f36c254dc7bbe0b00f85003d378189605338ec81c82", sigSha256: "0x552f921f24a6d53bf07ead104ea1bfe98bfbd7292ec79f2031f8b5a984eb2e82", sigFirst16: "0x126b7bb7dcbe62b44b798e3898317727" },
    { phrase: 0, index: 6, pub32: "0x5b0303d0ad644ebe39c43bd92cf0ad924650240acd4d3fb398425d5222a61436", sigSha256: "0xba0b60a8c9b6813a69fbacb8a68e452ba620227d0256c3db7c34186f503c8fda", sigFirst16: "0xe432caad4a54cd319d3069b219cf0685" },
    { phrase: 0, index: 7, pub32: "0x430c590f457e6655478b133dba633b1eda96acb06656cd99832b1c1b2e29fc71", sigSha256: "0xea363cd8a7c0ceb0c01da545ecf1d9ac4eb3603b560f9a5f0de7ef7a16e0d4f2", sigFirst16: "0x2b5346f074ebf23198456297aac59a80" },
    { phrase: 0, index: 8, pub32: "0xd8761ce72f2f84fe829e416ae87dc323a7dc4aeba1aca92d2b74bcf19e0c3790", sigSha256: "0xf828d845b88b8b30ec3025ebe8713e493f0b6b5eee03eb0c9f1f833b6dd4d06f", sigFirst16: "0xbf6f59274ab3bd41451f673fdc3b52fd" },
    { phrase: 0, index: 9, pub32: "0xbed44647d5e3c7c37798c985cc6ade39edc5eade3a47211b4fb078716171f25c", sigSha256: "0x50c625ad77135fa0271a6b992029371de614e6209582727b6b487a3cecd4b915", sigFirst16: "0x28e0c67fbf3307d594a71d9133b67ada" },
    { phrase: 1, index: 0, pub32: "0xa7f2de001255991cfa8c8432da413989921bc633a74b95d754491e612bdfcfe0", sigSha256: "0xfa788565ba3895c23afe2b501212b70032393863ac317e4500212ae97513069a", sigFirst16: "0x2049e0ffc636610a6f7b19819887fbfa" },
    { phrase: 1, index: 1, pub32: "0x1e441fdb0b4ae1c41e9e27f8519028f7c8c12aa247caaf9029387ad92cd4e271", sigSha256: "0xe3c8b6c5595e52e834a0f7d42398280d709c2246624f23b8e25eaca60c42c4a7", sigFirst16: "0x298a0d44995a99a5d9d51f74b13cb4d8" },
    { phrase: 1, index: 2, pub32: "0xe5ab110fce368c80fadc4e4ed2cbe688ed8c83bd5e63cceed88631422b883a9f", sigSha256: "0x3eb062e034ebdf55a56e783c7675c50d34e01b52c4a42d97df4eb34efb8e748d", sigFirst16: "0x7e86268f583704dd504a461993917871" },
    { phrase: 1, index: 3, pub32: "0x2e5107f064ad93dd1d052cb84cf1a5a68da5da480f2e03aeee63e33ae03f3a00", sigSha256: "0x05f6c889cb72795d1f2990c27754e198e42beb23ec4b382533c804973f75d1e9", sigFirst16: "0x38ccf9cdaa9fefca17689011ee7c621f" },
    { phrase: 1, index: 4, pub32: "0x6fba931f5c6d6b3122655438e5524482b4160e621cba34a17b27c1ccddba4193", sigSha256: "0x26117a5636cd94ae54f248e621183e870efd8207e423633b80f6cc9d50538526", sigFirst16: "0xe3507bffdcae1ba2d0eba007ccb72514" },
    { phrase: 1, index: 5, pub32: "0x1cc7282a881e7210299545a90d42b0f8fa581f0d15a199ee38b243ffa8a2dcbc", sigSha256: "0xe556c5107de5fe311288620a0287732b9c8d2b2d05a50982430288141f8e37ef", sigFirst16: "0x7ffc2dd428e79098fb46c653e128170c" },
    { phrase: 1, index: 6, pub32: "0x46983cf5bb01f710e5264cf08f7cfa2cda0042b6485c6cfd798421f8f9510135", sigSha256: "0xccf434b9982a9ac5c0d007ad906039c1cc2bc8f2dfa6ec93af143cb2dfb97179", sigFirst16: "0x13e2753955678ab40de92adac59d12a3" },
    { phrase: 1, index: 7, pub32: "0x2a19a00ea765f10f5ba195e4de576c0eaaced0b3c4ac8079ce08586b946d9f4e", sigSha256: "0x20080844e1eed236b6e8f5ae985f72756252fcb4aa959593a45b144bec6454ea", sigFirst16: "0x4e699056bdea5ea9075883d58c1b9406" },
    { phrase: 1, index: 8, pub32: "0x9644c9b0be3081f134e7b03f8ed2aaff429f9002e4ded5ad3d7814b6cf22ca27", sigSha256: "0x7592c594d3158c773da3fd835d0939bda3ee605f7a0396b5c8d5f5b4259237be", sigFirst16: "0x1718d293186980ae4a6a8b578d047d3d" },
    { phrase: 1, index: 9, pub32: "0xbe5dfeb4be74988660c0659f54305c5e8e3a6ce563e162d7914a98c3b9c60c48", sigSha256: "0x3612ac5249b1291f6d4cb170cd0fc090f0e043dfebfe56f1e241f28d533a3129", sigFirst16: "0xc2ffed95d744eb7d6ff24f0fda5f3f8c" },
    { phrase: 2, index: 0, pub32: "0x648f61e1fab9b1f56855f05a2873828c0cfdd7b80b30e7dc28a914480a23ab3d", sigSha256: "0x752d5de442e7cf3d288925af57daeed435b059f2b6ed093c5b0b249fe8966ec8", sigFirst16: "0xdb8e487510be25d798d22102f44dd0d8" },
    { phrase: 2, index: 1, pub32: "0xfe750aea3bf01c7d58f565ac837fedb8e72575a1dd9b3121769e59053f21caf5", sigSha256: "0x0b74b6c7d2ac3975c48ff5a7d1a048a1fb1ee02e352b7665708656b4b63c2641", sigFirst16: "0xa5d70afdb62ee6974da2c4849d0ebcd8" },
    { phrase: 2, index: 2, pub32: "0x2bcfea5fb91038fba5e651ac6596d39932d073233bedd58fb26599a4b94c132e", sigSha256: "0x72d79ca7d12d654e1f1d77122c0e46829e75dc4a9897937dd6c6d5a2da0d32e1", sigFirst16: "0x030ef9918f096645e70463807e65081d" },
    { phrase: 2, index: 3, pub32: "0x32bea6c047572f20f8f2d0611b91182ef9deaed0c27a7be463b3f84f43e0b55d", sigSha256: "0x9905fce475892511bb881235ee25146d2a3bac4d0f7114ee91f9c3207411e0c2", sigFirst16: "0xd96d3694fee80f3c5ed994b5a9bc7777" },
    { phrase: 2, index: 4, pub32: "0x08d387eda7b39656f331739fed56c82885e04044e1074b513ea8877dd4d96f1f", sigSha256: "0xabb1891107af09a7eeac73b11eb15094b7f34652b1370137e3a7b9bccaf5418d", sigFirst16: "0xc05e6a4d3c233eda7bc8f403b849587e" },
    { phrase: 2, index: 5, pub32: "0x62eb46779acadba0159d1fd19fe9fe7e7d657a4f0ab348e7b59604619a461579", sigSha256: "0x13ae02aee380786d6899a3a0fb3ac147241b0c86590f9b6fa8f418a90e86027c", sigFirst16: "0xb695144c0941fa26862dacc30c528b0a" },
    { phrase: 2, index: 6, pub32: "0x8af1370580d5e229608770731826bd620b8f7acfad3f99bccba26e89fddb10b5", sigSha256: "0x53380b8198e8de734ea9faf8a62649af11959fdc8e1cb40acbfc75fac2b8f17d", sigFirst16: "0xc5b675121d8891b4e820c5f18153640c" },
    { phrase: 2, index: 7, pub32: "0x8c3cea99050209e485e60480045a3020e1fc2b569f29e87ec474fa56ed1776e7", sigSha256: "0x632007c880eb8e0c7bd3fa8a363fea7ed0da0ae9b27dfa48a68e97ef332f3ec6", sigFirst16: "0x0536cffb9c82d8c5e7251cda0e764a2f" },
    { phrase: 2, index: 8, pub32: "0x86ad91fef2018a1be17a8ac01b623a285910c45c1812ab58e61021f9809eb61c", sigSha256: "0x8dbcb7b21abc76d2a383aff4894fd92db7808ce67f9fd7cbf50e73b9f8799406", sigFirst16: "0x688cc3a8736beb2e16ad106aee8eb442" },
    { phrase: 2, index: 9, pub32: "0x0929f0fc9b7492fc091394467f084feb4064fda3f48cbcf17cb92db1bdcf4dd8", sigSha256: "0x3a76561401de4935e023a31b67be38993c440c1f51ddc62d6bde70a206d792f0", sigFirst16: "0x15642ac59bf138106b11e94edda6f548" },
  ],
} as const;
