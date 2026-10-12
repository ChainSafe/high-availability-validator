# Ethereum post-quantum validator signatures: state of play (as of 2026-09-24)

Research to inform the design of a high-availability (HA) validator client + signer that must stay safe once validator keys are hash-based and stateful.

All web sources were accessed 2026-09-24. Every substantive claim carries a numbered citation [n] resolving to Section 9. Statements marked **CONFIRMED** are directly supported by the cited source; statements marked **INTERPRETATION** are the author's inference and should be treated as hypotheses.

Local check: `grep -ril "quantum|xmss|hash-sig|leansig|post-quantum|sphincs|winternitz"` over `packages/high-availability/.research/{vouch,dirk,vero}` returned **no matches**. None of the three reference codebases mention PQ signatures.

---

## 1 Executive summary

1. **Scheme (CONFIRMED).** Ethereum's consensus layer is converging on **leanXMSS**: a "Generalized XMSS" synchronized (stateful) hash-based signature with a target-sum Winternitz one-time signature (OTS) at the leaves, from the Drake/Khovratovich/Kudinov/Wagner paper "Hash-Based Multi-Signatures for Post-Quantum Ethereum" (IACR CiC, Apr 2025) [1][2]. Reference implementation: `leanEthereum/leanSig` (Rust, formerly `b-wagn/hash-sig`) [3][6]. Public roadmap sites name it explicitly: "hash-based signatures (leanXMSS)" for validators [10][11].
2. **Two parameter lines currently coexist (CONFIRMED).**
   - *Poseidon2/KoalaBear line* (leanSig, leanSpec, EIP-8310 defaults, ethresear.ch registry post): tree height 32 (lifetime 2^32 epochs), `winternitz_w: 8`, `dimension: 46`, `target_sum: 200`, 52-byte public key (32-byte root + 20-byte parameter), ~3,112-byte signature, key generation "hours on a modern multi-core machine" for a full-lifetime key [7][9].
   - *BLAKE2s-over-binary-field line* (leanVM `xmss` crate, adopted by gean/ethlambda/lantern after the EF's 13 Aug 2026 announcement that it is "abandoning Poseidon for L1, pivoting to SHA or BLAKE"): `LOG_LIFETIME=32`, `V=42` chains, 3-bit chunks (chain length 8), `TARGET_SUM=195`, BLAKE2s 128-bit digests, 32-byte public key, **1,208-byte signature** [14][21][22][24]. BLAKE2s is described in leanVM's README as a placeholder with "SHA2, SHA3, and BLAKE3 under consideration" [20]. As of 22 Sep 2026 leanSpec still specifies the Poseidon scheme, and its fixtures no longer match the clients (leanSpec issue #1210) [16].
3. **Statefulness (CONFIRMED).** The OTS index is the **slot** ("synchronized" mode: "The leaf consumed by a signature is `f(epoch)` (or `f(slot)`); refusing to double-sign a slot is exactly refusing to reuse a leaf") [7]. Signing two *different* messages at one index leaks chain values and enables forgery [9][44][45]. Signing the *same* message twice at the same index is safe in both reference implementations because the encoding randomness is derived by a PRF from (seed, epoch, message), so signing is deterministic [4][22][23]. **INTERPRETATION:** an implementation that instead sampled fresh randomness (as the paper's abstract Construction 3 does) would make even same-message duplicates unsafe; an HA design must mandate deterministic randomness.
4. **Threshold/sharding (CONFIRMED).** No BLS-style linear m-of-n exists. A general impossibility result rules out black-box threshold signing of any hash-based scheme against a dishonest majority (Kumar/Kondi/Vanegas, NIST MPTS Jan 2026) [35]. Practical routes are (a) Kelsey/Lang/Lucks trusted-dealer distributed XMSS/LMS with a multi-GiB common reference value [34]; (b) PRAWNS (Boneh, Bünz et al., 21 Sep 2026): threshold PRF for Winternitz/XMSS, verifier-transparent, but no DKG and requires t > (n+f)/2 [36]; (c) generic MPC of Poseidon2 hash chains (< 1 s, 3 parties, Jan 2026) [37]. None targets leanXMSS specifically, none is production-ready, and none is integrated with any DVT stack. Obol, SSV, Lido and Attestant have published nothing on PQ that this search could find.
5. **Key lifecycle (CONFIRMED).** Sole secret is a 32-byte seed; the same (seed, epoch range) regenerates the same key pair [9][22]. Keys have an activation/epoch range fixed at generation; signing outside it errors [22]. Rotation/re-registration is an explicit open question in the registry design (a "sequence number or version field") [9].
6. **Aggregation / VC (CONFIRMED).** Individual signatures are aggregated by an untrusted aggregator role into a recursive leanVM proof (~1.2k sig/s on an M4 Max; 0.29 s per 2-to-1 recursion; block-level proofs 128–377 KiB) [20][29]. Validators hold **two** stateful keys (attestation key + proposer key) since pq-devnet-4 [30][33]. The proof system currently enforces one message per epoch, so even honest same-slot vote divergence is unrepresentable in a block proof (leanSpec #1209, leanVM #278, lantern #196) [17][18][19].
7. **Timeline (CONFIRMED).** Hegotá (implementation from late Q4 2026) is *not* the PQ fork; the only PQ item in it is EIP-8365 (retire 0x00 BLS withdrawal credentials) [13]. The PQ public-key registry sits in fork I*; a "minimum viable PQ" heartbeat + leanSPHINCS transactions in J*; PQ attestations in L* (possibly pulled to K*); full PQ resistance targeted December 2029 [12]. Production leanVM 2027, deployments 2028 [14].
8. **HA prior art (CONFIRMED).** The only Ethereum-specific HA mechanism is **EIP-8310 §5 reserved leaf ranges** (disjoint index ranges per signer instance, "A range MUST NOT be assigned to more than one signer instance simultaneously") [7]. Outside Ethereum: RFC 8391 §4.1.12 (partial private keys / load balancing) [44] and NIST SP 800-208 §7 (distributed multi-tree keys across modules) [45]. No ethresear.ch or EIP discussion of lease-based single-signer designs or redundant signers for leanXMSS was found.

---

## 2 Selected scheme and parameters

### 2.1 Scheme identity

**CONFIRMED.** The paper introduces "a family of hash-based signature schemes as post-quantum alternatives to BLS", "variants of the XMSS signature scheme, analyzed within a novel and unified framework" of *incomparable encodings*, with security proved in the standard model (no random oracle) and instantiations using "either SHA-3 (the conservative option) or Poseidon2 (the modern alternative)" [1][2]. The framework's Construction 3 ("Generalized XMSS") builds a Merkle tree over 2^h WOTS-style public keys; Construction 6 is "Target Sum Winternitz", which removes the checksum chains and gives "explicit control over hashing complexity" [1 §5.2, §8.2].

**CONFIRMED.** Naming: the EF's roadmap sites call the scheme **leanXMSS**; the Rust implementation is **leanSig**; the zkVM aggregator is **leanVM** (formerly leanMultisig); the executable Python spec is **leanSpec**, "used by approximately ten client teams" [10][11]. EIP-8310 uses the scheme identifier string `"leanxmss"` [7].

### 2.2 Parameters, Poseidon2/KoalaBear line

**CONFIRMED** from EIP-8310's example `scheme` object (created 2026-06-19) [7]:

```json
"scheme": { "name": "leanxmss", "params": {
  "hash": "<hash identifier>", "tree_height": 32, "hypertree_layers": 1,
  "encoding": "target_sum", "winternitz_w": 8, "dimension": 46, "target_sum": 200,
  "index_mode": "synchronized", "activation_epoch": 0, "lifetime_leaves": 4294967296 } }
```

**CONFIRMED** from the ethresear.ch registry post (1 Jun 2026; Coratger, Wambsgans, Ladislaus, Thiery, Drake) [9]:

| Item | Value |
|---|---|
| Hash | Poseidon (KoalaBear field p = 2^31 − 2^24 + 1); post notes cryptanalysis "forcing us to reconsider relying solely on Poseidon2", proposes SHA/BLAKE3 fallbacks |
| Tree | height 32, split into 16-bit top + 16-bit bottom halves ("O(√lifetime)" space) |
| Lifetime | "2^32 slots (~1632 years at 12-second slots)" |
| Public key | 52 bytes = 32-byte root + 20-byte public parameter |
| Signature | 3,112 bytes = 1,024 B Merkle path + 2,048 B chain values + 28 B encoding randomness (per-signature; other sources give 3,116 for the SSZ container, see §8) |
| Key generation | "hours on a modern multi-core machine (e.g., 8-16 cores)", a few MB RAM/disk |
| Secret | 32-byte PRF seed (SHAKE128 derivation) |
| Operational file | tens of MB of non-secret cached tree (SSZ) |
| Verification | "roughly 122 chain hashes in total" + Merkle path |

**CONFIRMED.** leanSig's checked-in Poseidon instantiations (lifetimes 2^18 and 2^20; w ∈ {1,2,4,8}; e.g. w=8: 20 chunks, target sum 2550/2805, with the caveat that for w=8 "chains are very long ... signing may fail from time to time") are research parameter sets, not the production set [5]. The 2^32 production-shaped set is referenced by third parties as `SIGAbortingTargetSumLifetime32Dim46Base8` (LOG_LIFETIME 32, DIMENSION 46, BASE 8, TARGET_SUM 200) [60]. The paper's own benchmarks (M3 Pro, single-threaded) for Poseidon2 target-sum w=4, L=2^18: keygen 312 s, sign 1.09 ms, verify 0.65 ms, 1.58 KiB; for SHA-3 the same row is 31 s / 83 µs / 60 µs / 1.39 KiB; Poseidon2 was "significantly slower ... a factor of about 10" [1 Tables 2–3]. Keygen time is linear in lifetime [1 §8.2].

**CONFIRMED.** Independent measurements (Feb 2026, M4 Max): signing ~0.53 ms, verification ~0.19 ms, signature ~3 kB [28].

### 2.3 Parameters, BLAKE2s/binary-field line (current client reality)

**CONFIRMED.** On 13 Aug 2026 Justin Drake posted: "Goodbye, Poseidon! An epic 8-year, 8-figure rabbit hole in post-quantum cryptography reaches its dream conclusion. The Ethereum Foundation is abandoning Poseidon for L1, pivoting to SHA or BLAKE." Production leanVM is now targeted for 2027, with CL/DL/EL deployments in 2028 [14][15]. The reason given is binary-field proof systems (Binius lineage) making SHA-2/BLAKE circuits cheap, not a published break of Poseidon [15][29].

**CONFIRMED.** leanVM `crates/xmss` (main branch): `LOG_LIFETIME = 32`, `V = 42` WOTS chains, `W = 3` chunk bits, `CHAIN_LENGTH = 8`, `TARGET_SUM = 195`, BLAKE2s with 128-bit output; serialized public key 32 bytes, WOTS part 696 bytes, full signature **1,208 bytes**; "Each epoch in the key's range may sign only one message" [21]. leanVM README: 192-bit binary field (degree-3 tower over a 64-bit field), WHIR/Ligerito PCS, "BLAKE2s (placeholder; SHA2, SHA3, BLAKE3 under consideration)" [20].

**CONFIRMED.** ethlambda PR #606 (3 Sep 2026) moved from "Poseidon over KoalaBear" to "BLAKE2s over binary fields", `XmssTargetSumLifetime32Dim42Base8`, pubkey 52→32 bytes, signature 1,208 bytes, and notes "every genesis key and every stored proof from before the rewrite is invalid" [24]. leanSpec issue #1210 (22 Sep 2026): "Spec specifies Poseidon XMSS (52-byte pubkey) while every client runs leanVM's BLAKE2s (32-byte); fixtures are unusable" [16].

**INTERPRETATION.** The scheme *structure* (synchronized Generalized XMSS, target-sum encoding, height-32 single tree, seed-derived keys, slot-as-index) is stable across both lines; only the hash, field encoding and exact (v, w, T) differ. An HA design should be parameterized on `scheme.params` as EIP-8310 does, and should expect at least one more parameter change before mainnet.

### 2.4 Execution layer (accounts), for context only

**CONFIRMED.** The EL path is deliberately scheme-agnostic: EIP-7932 "Secondary Signature Algorithms" registry [47]; EIP-8051 ML-DSA precompile (Draft, created 2025-10-15, 4,500 gas, depends on EIP-7932) [48]; EIP-8052 Falcon precompile (Draft) [49]; EIP-8141 "Frame Transaction" (Draft, 2026-01-29, Hegotá headliner) provides "a native off-ramp ... to post-quantum (PQ) secure systems" via account abstraction but defines no PQ scheme itself [46][13]. leanSPHINCS is a competition ("sig.golf") for a *stateless* hash-based account signature with 32-byte public keys; submissions are currently closed [50]. The EF's Sep 2026 priorities put "leanSPHINCS transactions on the execution layer" in fork J* [12]. An ethresear.ch post (15 Sep 2026) argues hash-based for CL (aggregation via proofs, circuit efficiency, permanent storage) and scheme-neutral lattice/hash for EL [54]. Note: several news outlets mislabel EIP-8141 as the leanXMSS EIP; that is incorrect — EIP-8141 is the execution-layer frame transaction [46].

---

## 3 Statefulness and OTS index semantics

### 3.1 How the index is chosen

**CONFIRMED (paper).** Definition 7: `Sig(sk, ep, m)` takes "an epoch ep ∈ [L]"; Definition 8's signing oracle "can only be called once per epoch" (`If Signed[ep] ≠ ⊥, then return ⊥`) [1 §3.2]. Motivation: "in the proof-of-stake setting where validators sign only once per slot, a synchronized scheme suffices" and footnote 6: "in proof-of-stake, validators sign one block per epoch, and signing twice per epoch is considered malicious behavior and punished" [1 §1.1, §2.2].

**CONFIRMED (implementations).** leanSig: `sign(sk, epoch, message)`; "Each pair of secret key and epoch must not be used twice"; asserts the epoch lies in the key's activation and prepared intervals [3][4]. leanVM: `sign(secret_key, message, epoch) -> Result<_, XmssSignError>`; returns `EpochOutOfRange` if `epoch < epoch_start || epoch > epoch_end`; "Never use the same key and epoch to sign two different messages" [22].

**CONFIRMED (protocol binding).** EIP-8310 §3 defines two `index_mode`s. `synchronized`: "The leaf consumed by a signature is `f(epoch)` (or `f(slot)`); refusing to double-sign a slot is exactly refusing to reuse a leaf", with state authority delegated to the EIP-3076 slashing-protection database. `counter`: a dedicated durable store keyed by keystore UUID [7]. The registry post: "validators are required to sign exactly once per epoch ... each signature to a specific sequential position" [9]. ethlambda: "In Lean Consensus every validator votes in every slot, thus each XMSS key index is used exactly once per slot" [27]. leanVM aggregation groups claims "by epoch with one XmssGroup per slot" [24].

**CONFIRMED (two keys).** pq-devnet-4 introduced "proposer keys for validators (attestation key + proposer key), enabling block signing" [30]; Ream: "the attestation key is used regularly hence larger in size compared to the proposal key which is only used for block proposal" [33]; ethlambda derives "an attestation and a proposal XMSS key per validator from the seed" [26].

**INTERPRETATION.** Because index = slot, a validator's *attestation* key consumes exactly one leaf per slot whether or not it signs, and a *proposer* key consumes one leaf per proposed slot. There is no counter to persist: the "state" is the set of slots already signed, which is exactly what a slashing-protection DB records. The security problem is therefore identical in *shape* to today's anti-slashing problem, but the *consequence* changes from a slashing penalty to silent key compromise.

### 3.2 What happens on index reuse with two different messages

**CONFIRMED.** RFC 8391 §3.1: "if a private key is used to sign two different messages, the scheme becomes insecure"; §1.1: "If a secret key state is used twice, no cryptographic security guarantees remain" [44]. NIST SP 800-208 §9.1: "If an attacker were able to obtain signatures for two different messages created using the same one-time signature (OTS) key, then it would become computationally feasible for that attacker to create forgeries" [45]. Registry post: double signing compromises the key by "leaking enough intermediate hash information to let an attacker forge signatures" [9]. EIP-8310: leaf reuse is "catastrophic and silent" unlike slashing penalties [7].

**INTERPRETATION (mechanism).** In target-sum WOTS each signature reveals, for every chain i, the chain value at position x_i of the codeword x. Two signatures at the same epoch with codewords x ≠ x' reveal position min(x_i, x'_i) on every chain; since hash chains are one-way only backwards, the attacker can now sign any message whose (ground) codeword x'' satisfies x''_i ≥ min(x_i, x'_i) for all i, and can grind the public randomness ρ to hit such a codeword. This is exactly the "incomparability" guarantee the paper's framework provides for *one* exposed codeword [1 §4]. It also means leakage is *immediate*: an attacker who sees both signatures on the gossip network can forge before any on-chain detection.

### 3.3 Signing the same message twice at the same index

**CONFIRMED.** leanSig derives ρ via PRF: "we get the randomness from the PRF which ensures that signing is deterministic. The PRF is applied to the message and the epoch" and "While the intention is that users of the scheme never call sign twice with the same (epoch, sk) pair, this deterministic approach ensures that calling sign twice is fine, as long as the message stays the same" (verified by `test_deterministic`) [4]. leanVM: randomness is `find_randomness_for_wots_encoding(message, epoch, public_param, seed)`; "Signing is deterministic" [22][23]. ethlambda's benchmark observed "identical block roots" across reruns from cached keys [26].

**CONFIRMED (contrast with the paper).** The paper's abstract Construction 3 samples "ρ ←$ R" fresh in the signing loop and defines *strong* unforgeability ("a forgery is even considered valid if it is for a message that has been queried before, but with a new signature") [1 §3.2, Construction 3]. Remark 7 notes PRF-derived keys are a practical optimization not modelled.

**INTERPRETATION.** Same-message replay safety is a property of the *implementation*, not of the scheme. Two replicas holding the same seed will emit byte-identical signatures for identical (epoch, message) — a benign duplicate. But if any signer in the fleet used a non-deterministic ρ (or a different PRF/tweak), two signatures on the same message would expose two different codewords and leak exactly as in §3.2. An HA signer must therefore (a) pin a single deterministic implementation across replicas and (b) still treat "same slot, different message bytes" as a hard-fail, since any difference in AttestationData (head/target disagreement) yields a different message hash. NIST SP 800-208 footnote 9 additionally warns that implementations which re-sign the same message deterministically "are vulnerable to fault injection attacks" [45] — relevant if the signer is an HSM-class device.

### 3.4 Honest same-slot divergence is a live protocol issue

**CONFIRMED.** leanVM's `rec_aggregation` rejects two claims at one epoch with different messages (`ConflictingMessages`, "two claims at one epoch carry different messages") and "a slot can only contain one message, making certain fork scenarios unrepresentable" [24][18]. Because leanSpec permits blocks to carry several AttestationData for the same slot (honest validators disagreeing on head/target), proposers on lantern and ethlambda lost 186 and 41 slots in an 8-hour, 14-validator devnet; gean filtered to one AttestationData per slot and lost none (leanSpec #1209, 20 Sep 2026; lantern #196, 19 Sep 2026; leanVM #278 closed) [17][19][18]. The issue author notes this is a *proof-system* choice ("XMSS's actual security guarantee is one message per key per epoch"), not key compromise, because the two messages come from *different* keys [18].

**INTERPRETATION.** For an HA signer the takeaway is different: two *replicas of the same key* producing head-divergent votes in the same slot is precisely the compromise case, and nothing at the aggregation layer prevents both signatures from being gossiped. Coordination must happen before signing.

---

## 4 Threshold / distributed / sharded signing feasibility

### 4.1 Why BLS-style sharding does not transfer

**INTERPRETATION.** Dirk/Obol/SSV rely on the linearity of BLS: Shamir shares of the secret scalar yield partial signatures that Lagrange-combine into a single standard signature, with no per-signer coordination. leanXMSS has no algebraic structure; the "secret" is a seed expanded through hash chains, and the signature is a set of chain intermediates plus a Merkle path. Sharding the seed gives nothing useful without computing hashes on shares.

### 4.2 Negative results

**CONFIRMED.** Kumar, Kondi, Vanegas, "Black-Box Threshold Signing of Hash-Based Signatures is Impossible" (NIST MPTS 2026, 29 Jan 2026; paper ia.cr/2023/1381): "there exists no protocol secure against a majority of malicious parties that realizes the signing algorithm of any hash-based signature scheme in an oracle-respecting manner" — covering SPHINCS, SPHINCS+, XMSS; any distributed signing must evaluate the hash function inside MPC [35]. An earlier attempt to threshold SPHINCS+ with generic MPC needed ~85 minutes per signature [34 (citing prior work)]. Porechna (Sep 2026) frames the general tension: "no design simultaneously provides native output, unilateral-signing resistance, and threshold-layer agility" [40]; her earlier paper proposes "signature-agnostic MPC custody" where members authenticate with ordinary (possibly hash-based) signatures and a Shamir "threshold seal" gates authorization — i.e. policy outside the signature, not a threshold signature [39]. De Sclavis et al. (27 Aug 2026) survey thresholdization across PQ paradigms [38].

### 4.3 Positive constructions

**CONFIRMED.**
- **Kelsey, Lang, Lucks** (IACR CiC 2(2), 7 Jul 2025; eprint 2022/241): "techniques to transform existing stateful hash based signature (HBS) schemes, such as LMS or XMSS, into efficient threshold and distributed signature schemes." Requires a **trusted dealer** and a "large (up to a few GiB, typically) common reference value for each new public key"; signing is "two round trips between the aggregator and each participating trustee"; trustees store PRF material plus used-index tracking; a compromised aggregator/CRV can deny but not forge; the design is "a powerful practical defense against accidental reuse of a one-time key" [34].
- **PRAWNS** (Boneh, Bünz, "Justin D.", Litchev, Nazirkhanova; eprint 2026/2142, 21 Sep 2026): "an efficient threshold mechanism that is well suited for certain hash-based signatures"; output "has the same format as a non-threshold hash-based signature" and hides n and t; "can be used to thresholdize one-time signature schemes, such as Winternitz, and a few-time schemes, such as XMSS, HORS, FORS"; parties can be added/removed without changing the public key. Limitations: "does not support an efficient distributed key generation protocol (DKG)"; the scalable variant uses a lattice (LWE) threshold PRF on the *signer* side only (verifier stays hash-based); the purely hash-based variant is efficient only when C(n,t) is small. Crucially, because uncoordinated quorums could sign two messages under one OTS key, security needs **t > (n+f)/2** (e.g. f ≤ n/3 ⇒ t > 2n/3). The paper explicitly cites "Ethereum's LeanSig" as motivation [36].
- **Adomnicăi** (IACR CiC 2(4), 8 Jan 2026): MPC evaluation of Poseidon2 hash chains in MP-SPDZ, "signing times less than 1 second in a 3-party setting for practical parameter sets", with a precomputation trade-off enabling non-interactive online signing [37].
- **Distributed Quorum Signatures** (Kniep, Sliwinski, Wattenhofer, 20 Jul 2026) are a *consensus-level* replacement for BLS quorum certificates using ordinary signatures, not a threshold scheme [41]. **Lemur** (CCS 2026) is a *lattice* synchronized multi-signature for Ethereum-like settings, an alternative to hash-based, not a thresholdization [42].

### 4.4 DVT / signer vendors

**CONFIRMED (absence).** Repeated searches (general, and restricted to obol.org, ssv.network, attestant.io domains; Lido research forum) returned no public statement, roadmap item, or GitHub issue from Obol, SSV, Lido, or Attestant/Dirk about post-quantum, XMSS, or leanSig. The only "distributed signing" remark in Ethereum PQ discourse is the ethresear.ch observation that validator aggregation via proofs avoids "the need for distributed state coordination across validator pools" [54] — which concerns aggregation, not key sharding.

### 4.5 Conclusion on Dirk-style sharding

**CONFIRMED + INTERPRETATION.** Dirk-style m-of-n threshold sharding of a leanXMSS key is **not available today** at any cost. The nearest research options are:
- Kelsey/Lucks: trusted dealer, GiB-scale CRV per key, two round trips per signature, per-trustee index tracking — feasible in principle for 12 s slots, untested for 4 s slots and 2^32 lifetimes, and the dealer is a single point of trust at keygen.
- PRAWNS: verifier-transparent and dynamic membership, but no DKG (dealer again), t > 2n/3 for f ≤ n/3, and the scalable variant imports an LWE assumption into the signer; published three days before this report, unimplemented.
- MPC-of-hash: seconds-scale, precomputation-heavy, Poseidon2-specific (the field now being abandoned on L1).

Any near-term HA product should therefore assume **whole-key replication with strict single-active-signer discipline**, and treat threshold signing as a later upgrade path. The dual-threshold constraint in PRAWNS (an honest party must sit in every possible signing quorum) is worth noting: it is the cryptographic restatement of "no two replicas may sign independently".

---

## 5 Key lifecycle

### 5.1 Lifetime and activation

**CONFIRMED.** Lifetime 2^32 epochs, one per slot: "~1632 years at 12-second slots" [9]; at the 4-second slots used on pq-devnets (INTERPRETATION: ≈545 years). EIP-8310 records `activation_epoch` and `lifetime_leaves` as immutable scheme params [7]. leanSig `key_gen(rng, activation_epoch, num_active_epochs)` and leanVM `key_gen(rng, epoch_start, epoch_end)` both bind a signable range at generation [4][22]. Tree layout: leanSig keeps a top tree plus two consecutive bottom trees (each √L = 2^16 leaves) and requires `advance_preparation()` "as soon as half of the current prepared interval has passed" [3][4]; leanVM precomputes a top-tree "in-range band plus a thin spine" and caches one bottom subtree on demand, O(√R + LOG_LIFETIME) storage; ethlambda reports `advance_preparation` became a no-op [22][25]. leanroadmap.org: "Key lifetime parameters being determined for hash-based signatures" [57].

**INTERPRETATION.** Two distinct operational models exist: (i) generate the full 2^32 tree once, offline, in hours, and never rotate; (ii) generate a windowed key (activation range of e.g. 2^18 epochs, seconds) and periodically extend/regenerate. The public key (Merkle root) is the same in both only if the *full* tree root is computed; a windowed leanVM key over `epoch_start..=epoch_end` still commits to the full 2^32 root (the "thin spine"), so the registered key does not change when the window moves. Either way, HA replicas need the same seed and must agree on which windows are prepared.

### 5.2 Secret material and seed derivation

**CONFIRMED.** "the seed being the key's entire secret material"; WOTS secrets derive as `tweak_hash(public_param, TWEAK_TYPE_PRF, i, epoch, seed)` [22]; Poseidon line: 32-byte seed with SHAKE128 PRF [9]. EIP-8310 stores "the XMSS seed, not an expanded private key" under AEAD (aes-256-gcm recommended; argon2id allowed) [7]. hash-zig confirms keys/signatures interchange with leanSig via SSZ [60]. Key generation for windowed keys: ~7 s for 2^32 lifetime with 1,024 active epochs (Zig, SIMD) [60]; ethlambda 6.8 s for two keys sized to a benchmark window [26].

**CONFIRMED.** Additional per-validator secrets are being proposed: EIP-8321 "Hash-Chain RANDAO" (Draft, 5 Jul 2026) uses a separate 32-byte chain secret that "SHOULD be guarded like the signing key" but "should not be derived in a way that links it to the signing key", consumed one link per proposal [52]; a competing ethresear.ch proposal derives a PQ VRF key from the leanSig seed via domain separation and proves it with an ~81 ms WHIR proof per slot [53].

**INTERPRETATION.** Replicating the seed replicates the key exactly (both lines are fully seed-determined). Backup is trivial; *resume* is the hazard. If EIP-8321 lands, an HA signer also has a second sequential-consumption secret (the RANDAO chain) whose reveal index must be replicated with the same care.

### 5.3 Rotation / re-registration

**CONFIRMED.** Registry design requires re-registration support ("sequence number or version field to allow validators to update or rotate their keys in the future") and lists "How should the state accommodate key rotation or re-registration if a validator needs to switch hash functions?" as open [9]. Hash-function agility options: a per-entry hash tag, or registering a concatenation of 2–3 roots for different hashes up front ("generating these backup trees adds only a fraction of time") [9]. EIP-8394 (draft PR #12235, Aug 2026) generalizes the deposit contract to a `scheme` identifier with variable-length (≤ 8,192 B) keys/signatures and a one-way "BLS retired" mode [55]. EIP-8365 (Draft, 18 Jul 2026) retires 0x00 BLS withdrawal credentials so that "by the time a registry fork activates, no active validator carries 0x00 credentials" [51].

### 5.4 Backup / restore semantics (EIP-8310)

**CONFIRMED.** Keystore v5 distinguishes **Recover** ("reconstruct the key from the encrypted seed. This is always safe") from **Resume signing** ("requires the latest authoritative state and is unsafe from the keystore file alone"). `state.authoritative` "MUST be false in any keystore file"; "Import with empty/fresh state MUST be a hard error for a consumable key, not a warning"; "Restoring a keystore together with a stale state snapshot is the catastrophic case. Implementations MUST detect a regression of the high-water mark and refuse to sign until reconciled." Commit-before-sign: determine index → verify > high-water → durably persist (fsync + atomic rename) → compute → release; "Step 3 MUST complete before step 5". Required tests include "crash-injection between signature computation and state persistence demonstrating no reuse on restart" [7]. NIST SP 800-208 §8.1/§9.1 impose the same ordering and warn that a buffered file write "is not sufficient", recommending hardware monotonic counters where available [45].

---

## 6 Aggregation and validator-client implications

### 6.1 Aggregation

**CONFIRMED.** The paper adopts the "folklore method of aggregating signatures via (hash-based) succinct arguments" and proves the transformation under adaptive knowledge soundness; individual signatures are the SNARK witness; the design target is signatures "below 4 KiB" so that a 4-second slot with one second for aggregators is bandwidth-feasible [1 §1, §3.2, §8.3]. leanVM (M4 Max, CPU): XMSS aggregation 1,202 sig/s (900 signatures in ~0.75 s), 2→1 recursion 0.29 s, SPHINCS aggregation 285 sig/s [20]. Registry post: ~1k sig/s, 2-to-1 recursion "less than a second", proof 128–350 KiB, 123-bit provable security [9]. Survey (26 Aug 2026): block-level proof 128–377 KiB; 7–8 s per 10,000 signatures, "7–8× short of 1-second target"; aggregator is an untrusted, non-mandatory role decoupled from the proposer [29]. Devnet progression: devnet-1 naive aggregation (Jan 2026) → devnet-2 non-recursive (Feb) → devnet-3 aggregation committee (Mar) → devnet-4 recursive per-`attestation_data` aggregation, proposer picks one aggregate per message, `MAX_ATTESTATION_DATA` = 8 [31][30][32]. Devnet-5 folds "8 per-attestation_data aggregates and the block signature into a single block proof"; PQ interop #37 notes aggregation is "one-way" (combined proofs lose individual verifiability) [32]. ethlambda measured type-1 aggregation ~0.1 s/slot, type-2 merges 0.5–1.3 s after the binary-field switch (down from 27–83 s) [24][26].

### 6.2 What the VC/signer does differently from BLS

**CONFIRMED.**
- One attestation signature per slot per attester key; block signatures use a separate proposer key [30][33][26].
- Signing API takes an explicit epoch; the key must be "active" and (leanSig) "prepared" for that epoch, otherwise it panics/errors (`EpochOutOfRange`) [4][22]. ZippelLabs' audit flagged leanSig's use of `assert!` on epoch state as an availability risk (Low-1) [62].
- Signature objects are ~1.2–3.1 kB (SSZ `Bytes3116` in the Poseidon-line containers; 1,208 B in leanVM) [16][21][24].
- Signing is sub-millisecond; verification ~0.2–0.65 ms [1][28]. Keygen for full-lifetime keys is hours [9].
- The VC needs no new cryptography for aggregation ("No new validator software requirements for signature generation"; aggregator is a separate role) [29].
- Keystore: EIP-8310 v5 JSON with `scheme`, non-authoritative `state` snapshot, and a required authoritative state store (EIP-3076 DB in synchronized mode) [7].
- Sync-lag gate: devnet clients skip attesting/proposing when the local head trails wall clock by > 4 slots [32] (INTERPRETATION: relevant because a lagging replica that later "catches up" could try to sign past slots).

### 6.3 Migration from BLS

**CONFIRMED.**
- Strawmap (25 Feb 2026): ~7 forks at ~6-month cadence through 2029; PQ registry (I*) → PQ attestations + real-time CL proofs (L*) → full PQ consensus [56].
- EF Protocol priorities (7 Sep 2026): "The post-quantum public-key registry sits in I*"; "post-quantum heartbeat on the consensus layer, leanDA sampling on the data layer, and leanSPHINCS transactions on the execution layer sit in J*" (minimum-viable PQ fallback); PQ attestations at L* with a possible swap to K*; "Full resistance across execution, consensus, and data remains the December 2029 target"; "The consensus layer ... cannot rely on cryptographic agility; its cryptography and aggregation schemes can only change through a hard fork" [12].
- Hegotá (Heze + Bogotá): headliners FOCIL (EIP-7805) and Frame Transactions (EIP-8141); "Our appetite beyond it is close to zero unless an addition directly supports post-quantum readiness"; EIP-8365 is "The one PQ item that belongs in Hegotá"; implementation start late Q4 2026 [13].
- Registry mechanics: `PostQuantumRegistration` consensus operation; authorization by withdrawal address (0x01/0x02) or BLS key (0x00); proof of possession = one XMSS signature over the payload; `MAX_PQ_REGISTRATIONS_PER_BLOCK` ≈ 16; "The Public Key Registry fork will occur first ... followed by the actual signature switch several forks later" [9]. Keys are generated offline in advance ("cold storage ... new key generation scripts") [9].
- Hybrid window: the RANDAO post describes "the dangerous hybrid window when both key types coexist" between I* and L* [53]. An alternative "Transient Quantum Resistance" proposal (Offchain Labs, Aug 2026) would keep BLS aggregation by binding ephemeral BLS keys to a long-term PQ identity each epoch [43].
- Timing statements: production leanVM 2027, CL/DL/EL deployments 2028 [14]; "L1 protocol upgrades could be completed by 2029" [10].

**INTERPRETATION.** From I* onward every validator holds a registered but *unused* PQ key for several forks. That is the window in which an HA signer product must already protect the PQ seed and its state without yet signing consensus messages with it (only the registration proof of possession).

---

## 7 HA-relevant prior discussion

### 7.1 Ethereum-specific

**CONFIRMED.**
- **EIP-8310 §5 Reserved leaf ranges.** "To support concurrent or high-throughput signers (e.g. builder-bid signing) without serializing every signature on one lock, a keystore MAY partition its leaf space into disjoint reserved ranges." Each range has its own authoritative high-water mark; "Ranges MUST be disjoint"; "A range MUST NOT be assigned to more than one signer instance simultaneously"; exhaustion must refuse, not borrow. Security considerations: "Cloning across hosts without disjoint ranges guarantees reuse"; stale-restore is "the dominant operational risk" [7]. The Magicians thread (23 Jun 2026) is a single post asking whether "range-based partitioning [is] the right mechanism for the builder-bid exhaustion case" and whether counter-mode durability is "implementable across clients"; no replies about HA, Dirk or Web3Signer [8].
- **Two machines = unsafe.** "Running the same validator key on two machines simultaneously is explicitly unsafe" [59].
- **Aggregation-layer enforcement** of one message per slot (leanSpec #1209, leanVM #278, lantern #196) [17][18][19] — see §3.4.
- **Kelsey/Lucks** distributed signing as accidental-reuse defence: multiple trustees "would have to fail identically" for a reuse to occur [34].

**CONFIRMED (absence).** No ethresear.ch post, EIP, or leanSig/leanSpec issue was found proposing lease-based single-signer election, replica index-space partitioning for *consensus* keys, or XMSS^MT subtree delegation for independent signers. EIP-8310 sets `hypertree_layers: 1` (single tree), so subtree delegation is not available in the current parameterization [7].

### 7.2 Standards bodies (general stateful-HBS guidance)

**CONFIRMED.**
- RFC 8391 §4.1.12: "Some applications might require working with partial private keys or copies of private keys. Examples include load balancing and delegation of signing rights or proxy signatures. ... applications MUST establish means that guarantee that each index, and thereby each WOTS+ key pair, is used to sign only a single message" [44].
- NIST SP 800-208 §7 "Distributed Multi-Tree Hash-Based Signatures": copying a stateful key "would create a risk of OTS key reuse"; the recommended pattern is HSS/XMSS^MT with "two levels of trees where the trees are instantiated on different cryptographic modules", bottom trees generated up front and signed once by the top key; or multiple independent keys with verifiers accepting any. §8.1 requires the index be persisted "before exporting a signature value or accepting another request to sign"; §9.1 warns buffered writes are insufficient and recommends monotonic counters [45].

**INTERPRETATION for HA design.**
- In *synchronized* mode the index is the slot, so index-range partitioning between replicas is meaningless for attestation duty (every replica would need the *same* slot). Reserved ranges only help for `counter`-mode keys (e.g. builder bids). HA for consensus keys therefore reduces to *exactly one signer per (key, slot)*, i.e. a strengthened slashing-protection problem: the coordination primitive already used by Dirk/Vouch/Vero (shared anti-slashing DB, or a single remote signer with local DB) is the right shape, but it must be *strictly* consistent (no eventual consistency, no "sign if DB unreachable" fallbacks), and the DB must record slot-level high-water marks for both keys.
- Because signatures are deterministic, a *duplicate* signing request with byte-identical AttestationData from a second replica is safe and can be answered from a cache; only *different* bytes at the same slot are fatal. A signer can therefore implement "idempotent sign": persist (slot → message hash, signature) and return the stored signature on exact match, refuse on mismatch.
- NIST's "multiple independent keys, verifier accepts any" pattern maps naturally onto the registry's multi-root agility option [9]; whether the protocol would accept a set of roots per validator for HA (not just for hash agility) is an open protocol question.
- The leanVM one-message-per-epoch constraint means a proposer cannot even *include* the second honest vote, so a replica that signs late with stale fork-choice both endangers the key and contributes nothing.

---

## 8 Open questions and uncertainties

1. **Final hash and parameters.** BLAKE2s is a declared placeholder [20]; SHA-2/SHA-3/BLAKE3 are under consideration; leanSpec has not yet adopted the binary-field line [16]. Signature size reports vary: 3,112 B [9], 3,116 B container [16], 2,536 B (pre-#539 ethlambda) [25], ~2,524 B [29], 1,208 B [21][24]. Treat every byte-size as provisional.
2. **Will consensus keys ever use `counter` mode?** EIP-8310 defines it, but every protocol description binds the index to the slot. If some duties (e.g. builder bids, aggregation-selection proofs, sync-committee-like messages) end up needing more than one signature per slot per key, the index model changes materially.
3. **Which duties need which key?** Two keys (attester, proposer) are confirmed on devnets [30]; whether aggregator duties, RANDAO (EIP-8321 vs seed-derived VRF [52][53]), or other messages require further stateful material is unsettled.
4. **Key rotation and multi-root registration.** Only "sequence number/version field" is mentioned [9]; no leanSpec logic exists yet.
5. **Hypertree.** `hypertree_layers: 1` today [7]; the paper mentions multi-tree as future work for large lifetimes [1 fn. 18]. A future `hypertree_layers > 1` would enable NIST §7-style subtree distribution.
6. **Threshold signing.** PRAWNS is three days old with no implementation and no DKG [36]; nothing is integrated with leanSig. DVT vendors have not spoken.
7. **Slot time.** Devnets run 4 s slots [30]; mainnet PQ attestations (L*) will run on whatever slot time the fast-finality arc has reached by then [12]; keygen/prepare windows scale accordingly.
8. **Hardware-module posture.** NIST requires FIPS 140 Level 3 modules with non-exportable keys for stateful HBS [45]; EIP-8310 instead relies on software keystores plus an authoritative state store [7]. Whether staking infrastructure adopts HSM-style monotonic counters is open.
9. **Same-message re-sign and fault injection.** Deterministic re-signing is safe in software but NIST flags fault-injection risk in modules that re-sign [45]; HA designs that answer duplicates from a signature cache avoid recomputation entirely (INTERPRETATION).
10. **News-source errors.** Several outlets claim "EIP-8141 for Hegotá replaces BLS with leanXMSS"; EIP-8141 is the execution-layer Frame Transaction [46]. The consensus-layer registry has not yet been assigned an EIP number as far as this search could determine.

---

## 9 Sources (all accessed 2026-09-24)

1. Drake, Khovratovich, Kudinov, Wagner, "Hash-Based Multi-Signatures for Post-Quantum Ethereum", IACR ePrint 2025/055 (CiC vol. 2 no. 1, 8 Apr 2025). https://eprint.iacr.org/2025/055 (PDF text extracted locally; sections cited by number)
2. IACR Communications in Cryptology landing page for [1]. https://cic.iacr.org/p/2/1/13
3. leanEthereum/leanSig README. https://github.com/leanEthereum/leanSig
4. leanSig `src/signature/generalized_xmss.rs`. https://raw.githubusercontent.com/leanEthereum/leanSig/main/src/signature/generalized_xmss.rs
5. leanSig `src/signature/generalized_xmss/instantiations_poseidon.rs`. https://raw.githubusercontent.com/leanEthereum/leanSig/main/src/signature/generalized_xmss/instantiations_poseidon.rs
6. b-wagn/hash-sig (original prototype, moved to leanSig). https://github.com/b-wagn/hash-sig
7. EIP-8310 "Post-Quantum Keystore for Stateful Keys" (Draft, created 2026-06-19). https://eips.ethereum.org/EIPS/eip-8310 ; raw: https://raw.githubusercontent.com/ethereum/EIPs/master/EIPS/eip-8310.md
8. Ethereum Magicians thread for EIP-8310 (23 Jun 2026). https://ethereum-magicians.org/t/eip-8310-post-quantum-keystore-for-stateful-keys/28853
9. Coratger, Wambsgans, Ladislaus, Thiery, Drake, "Exploring the Design Space for a Post-Quantum Public Key Registry for Ethereum Validators", ethresear.ch (1 Jun 2026). https://ethresear.ch/t/exploring-the-design-space-for-a-post-quantum-public-key-registry-for-ethereum-validators/25040
10. pq.ethereum.org, "Post-Quantum Ethereum". https://pq.ethereum.org/
11. ethereum.org, "Post-quantum cryptography on Ethereum" (page updated 8 Sep 2026). https://ethereum.org/roadmap/security/quantum-resistance/
12. EF Blog, "EF Protocol: Current and Emerging Priorities" (7 Sep 2026). https://blog.ethereum.org/2026/09/07/protocol-priorities
13. EF Blog, "EF Protocol: The Hegotá EIP Opinion Post and Tier List" (7 Sep 2026). https://blog.ethereum.org/2026/09/07/protocol-hegota-eips
14. Justin Drake, X post announcing the Poseidon → SHA/BLAKE pivot (13 Aug 2026). https://x.com/drakefjustin/status/2087905684180418733 (text via Bankless: https://www.bankless.com/read/news/justin-drake-the-ef-is-moving-away-from-poseidon-for-ethereum-l1)
15. ZKM, "Why Ethereum Walked Away from Poseidon" (Aug 2026). https://www.zkm.io/blog/why-ethereum-walked-away-from-poseidon
16. leanSpec issue #1210, "Spec specifies Poseidon XMSS (52-byte pubkey) while every client runs leanVM's BLAKE2s (32-byte)" (22 Sep 2026). https://github.com/leanEthereum/leanSpec/issues/1210
17. leanSpec issue #1209, "Blocks may carry two AttestationData for one slot, which no leanVM proof can express" (20 Sep 2026). https://github.com/leanEthereum/leanSpec/issues/1209
18. leanVM issue #278, "Can an XMSS aggregate carry two messages at one epoch?" (20 Sep 2026, closed). https://github.com/leanEthereum/leanVM/issues/278
19. bitminetech/lantern issue #196, "Block proof fails when two AttestationData share a slot" (19 Sep 2026). https://github.com/bitminetech/lantern/issues/196
20. leanEthereum/leanVM README (reached via https://github.com/leanEthereum/leanMultisig redirect). https://github.com/leanEthereum/leanVM
21. leanVM `crates/xmss/src/lib.rs`. https://raw.githubusercontent.com/leanEthereum/leanVM/main/crates/xmss/src/lib.rs
22. leanVM `crates/xmss/src/xmss.rs`. https://raw.githubusercontent.com/leanEthereum/leanVM/main/crates/xmss/src/xmss.rs
23. leanVM `crates/xmss/src/wots.rs`. https://raw.githubusercontent.com/leanEthereum/leanVM/main/crates/xmss/src/wots.rs
24. lambdaclass/ethlambda PR #606 (leanVM binary-field upgrade, 3 Sep 2026). https://github.com/lambdaclass/ethlambda/pull/606
25. lambdaclass/ethlambda PR #539 (track leanVM main, 24 Jul – 18 Sep 2026). https://github.com/lambdaclass/ethlambda/pull/539
26. lambdaclass/ethlambda PR #611 (block-building benchmark with real XMSS, merged 10 Sep 2026). https://github.com/lambdaclass/ethlambda/pull/611
27. LambdaClass, "Building a Minimalist Post-Quantum Ethereum Client: ethlambda's Architecture" (12 Feb 2026). https://blog.lambdaclass.com/building-a-minimalist-post-quantum-ethereum-client-ethlambdas-architecture/
28. LambdaClass, "Ethereum Signature Schemes Explained ... leanSig" (9 Feb 2026). https://blog.lambdaclass.com/ethereum-signature-schemes-explained-ecdsa-bls-xmss-and-post-quantum-leansig-with-rust-code-examples/
29. Goat Research, "From Aggregate Signatures to Aggregate Proofs: A Survey of Ethereum's Post-Quantum Consensus" (26 Aug 2026). https://hackmd.io/@goatresearch/H1G2tOCwGx
30. leanEthereum/pm, `pq-devnet-4.md`. https://github.com/leanEthereum/pm/blob/main/breakout-rooms/leanConsensus/pq-interop/pq-devnet-4.md
31. leanEthereum/pm, pq-interop README (devnet table). https://github.com/leanEthereum/pm/blob/main/breakout-rooms/leanConsensus/pq-interop/README.md
32. ethereum/pm issue #2035, "Post-Quantum (PQ) Interop #37" (29 Apr 2026). https://github.com/ethereum/pm/issues/2035
33. Ream Labs notes on attestation vs proposal keys (HackMD). https://hackmd.io/@Ayhm2-FHQhSLkoc1OEcr9g/r1_ay59lGl
34. Kelsey, Lang, Lucks, "Turning Hash-Based Signatures into Distributed Signatures and Threshold Signatures", IACR CiC 2(2) (7 Jul 2025); ePrint 2022/241. https://cic.iacr.org/p/2/2/24
35. Kumar, Kondi, Vanegas, "Black-Box Threshold Signing of Hash-Based Signatures is Impossible", NIST MPTS 2026 (29 Jan 2026); paper ia.cr/2023/1381. https://csrc.nist.gov/presentations/2026/mpts2026-4b4
36. Boneh, Bünz, D., Litchev, Nazirkhanova, "PRAWNS: Threshold Hash-Based Signatures from Threshold PRFs", IACR ePrint 2026/2142 (21 Sep 2026). https://eprint.iacr.org/2026/2142
37. Adomnicăi, "Towards Practical Multi-Party Hash Chains using Arithmetization-Oriented Primitives", IACR CiC 2(4) (8 Jan 2026). https://cic.iacr.org/p/2/4/23
38. De Sclavis, Nardelli, Pedicini, "Thresholding Post-Quantum Signatures", arXiv 2608.26792 (27 Aug 2026). https://arxiv.org/abs/2608.26792
39. Porechna, "Threshold Authorization Without Threshold Signatures: Signature-Agnostic MPC Custody", arXiv 2607.08226 (9 Jul 2026). https://arxiv.org/abs/2607.08226
40. Porechna, "The Native-Signature Boundary in Post-Quantum Distributed Authorization", arXiv 2609.03547 (3 Sep 2026). https://arxiv.org/abs/2609.03547
41. Kniep, Sliwinski, Wattenhofer, "Byzantine Fault-Tolerant Post-Quantum Distributed Quorum Signatures", arXiv 2607.17700 (20 Jul 2026). https://arxiv.org/abs/2607.17700
42. Lin, Esgin, Sakzad, Steinfeld, Saarinen, "Lemur: Scalable Post-Quantum Synchronized Multi-Signatures", IACR ePrint 2026/1161 (rev. 2 Sep 2026; ACM CCS 2026). https://eprint.iacr.org/2026/1161
43. Anchuri, Campanelli, Gennaro, "Transient Quantum Resistance, with Application to Ethereum Consensus", IACR ePrint 2026/1660 (15 Aug 2026). https://eprint.iacr.org/2026/1660
44. RFC 8391, "XMSS: eXtended Merkle Signature Scheme" (§1.1, §3.1, §4.1.12, §4.2). https://www.rfc-editor.org/rfc/rfc8391.html
45. NIST SP 800-208, "Recommendation for Stateful Hash-Based Signature Schemes" (§1, §7, §8.1, §9.1). https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-208.pdf
46. EIP-8141 "Frame Transaction" (Draft, 2026-01-29). https://eips.ethereum.org/EIPS/eip-8141
47. EIP-7932 "Secondary Signature Algorithms". https://eips.ethereum.org/EIPS/eip-7932
48. EIP-8051 "Precompile for ML-DSA signature verification" (Draft, 2025-10-15). https://eips.ethereum.org/EIPS/eip-8051
49. EIP-8052 "Precompile for Falcon support" (Draft). https://eips.ethereum.org/EIPS/eip-8052
50. leanEthereum/leanSphincs (sig.golf) draft competition rules. https://github.com/leanEthereum/leanSphincs
51. EIP-8365 "BLS withdrawal credential retirement" (Draft, 2026-07-18). https://eips.ethereum.org/EIPS/eip-8365
52. EIP-8321 "Hash-Chain RANDAO" (Draft, 2026-07-05). https://eips.ethereum.org/EIPS/eip-8321
53. arianaraghi, "RANDAO Breaks at L*: A Post-Quantum VRF for Ethereum", ethresear.ch (20 May 2026). https://ethresear.ch/t/randao-breaks-at-l-a-post-quantum-vrf-for-ethereum/24906
54. Toolabi, "Post-Quantum Lattice or Hash-Based: One Question, Two Right Answers", ethresear.ch (15 Sep 2026). https://ethresear.ch/t/post-quantum-lattice-or-hash-based-one-question-two-right-answers/26003
55. Draft EIP "post-quantum deposit contract" (proposed number EIP-8394), ethereum/EIPs PR #12235 (Aug 2026); reported by Decrypt (26 Aug 2026). https://github.com/ethereum/EIPs/pull/12235 ; https://decrypt.co/376599/ethereum-devs-propose-deposit-contract-overhaul-to-quantum-proof-staking
56. Justin Drake, "Introducing strawmap" X post (25 Feb 2026); coverage The Block (26 Feb 2026). https://x.com/drakefjustin/status/2026755969540108659 ; https://www.theblock.co/news/ecosystems/2026-02-26-ethereum-foundation-researchers-publish-strawmap-outlining-seven-forks-through-2029-391406
57. Lean Consensus Roadmap. https://leanroadmap.org/
58. Coratger, "Lean Consensus: 2026 Plan" (HackMD). https://hackmd.io/@tcoratger/ryS1ElrWbx
59. "Ethereum's Lean Consensus: Breaking Down the Quantum-Safe Signature Problem" (HackMD, @Annie25). https://hackmd.io/@Annie25/r1rHSG9AWx
60. blockblaz/hash-zig (Zig port of leanSig; keygen timings). https://github.com/blockblaz/hash-zig
61. geanlabs/hash-sig-cli (keygen CLI, proposer/attester keys). https://github.com/geanlabs/hash-sig-cli
62. ZippelLabs, "LeanSig Research – Disclosures" (HackMD). https://hackmd.io/@ZippelLabs/B1RWRwsHZl
63. The Defiant, "Ethereum Researchers Lay Out Post-Quantum Key Registry as First Concrete Migration Step" (Jun 2026). https://thedefiant.io/news/blockchains/ethereum-researchers-lay-out-post-quantum-key-registry-as-first-concrete-migration-step
64. Coratger, HackMD summary of [1]. https://hackmd.io/@tcoratger/S1t-qhPFJx
65. Decrypt, "Ethereum Foundation Forms Post-Quantum Team" (Jan 2026); Drake X post (Jan 2026). https://decrypt.co/355798/ethereum-foundation-forms-post-quantum-team-security-concerns-mount ; https://x.com/drakefjustin/status/2014791629408784816
