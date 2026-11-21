#!/usr/bin/env python3
"""Audit what remote signers signed, from their history logs.

Usage: audit.py <beacon api url> <rogue obtained.json or -> <history dir> [<history dir> ...]

Each history dir is a copy of a signer's `<dataDir>/history` (EIP-3076 files, one per flush).
Checks, per key, over everything every signer recorded:
  - no two different blocks at one slot;
  - no two different attestations for one target epoch;
  - no attestation surrounding another.
Then: every signature the rogue client obtained is in the log (nothing is signed unrecorded), and
no validator on the chain is slashed. Exit code 1 on any violation. Standard library only.
"""

import glob
import json
import os
import sys
import urllib.request

bn, obtained_file, dirs = sys.argv[1].rstrip("/"), sys.argv[2], sys.argv[3:]
blocks = {}  # pubkey -> slot -> set(signing_root)
votes = {}  # pubkey -> target -> set((source, signing_root))
files = 0
for d in dirs:
    for path in glob.glob(os.path.join(d, "**", "*.json"), recursive=True):
        files += 1
        with open(path) as f:
            doc = json.load(f)
        for entry in doc["data"]:
            pk = entry["pubkey"]
            for b in entry.get("signed_blocks", []):
                blocks.setdefault(pk, {}).setdefault(int(b["slot"]), set()).add(b["signing_root"])
            for a in entry.get("signed_attestations", []):
                votes.setdefault(pk, {}).setdefault(int(a["target_epoch"]), set()).add(
                    (int(a["source_epoch"]), a["signing_root"])
                )

violations = []
for pk, by_slot in blocks.items():
    for slot, roots in by_slot.items():
        if len(roots) > 1:
            violations.append(f"double proposal {pk[:14]} slot {slot}")
for pk, by_target in votes.items():
    for target, entries in by_target.items():
        if len(entries) > 1:
            violations.append(f"double vote {pk[:14]} target {target}")
    spans = sorted((s, t) for t, entries in by_target.items() for s, _ in entries)
    for i, (s1, t1) in enumerate(spans):
        for s2, t2 in spans[i + 1 :]:
            if (s1 < s2 and t2 < t1) or (s2 < s1 and t1 < t2):
                violations.append(f"surround vote {pk[:14]} {s1}->{t1} and {s2}->{t2}")

unrecorded = []
obtained = []
if obtained_file != "-":
    with open(obtained_file) as f:
        obtained = json.load(f)
    for o in obtained:
        if o["type"] == "block":
            if o["slot"] not in blocks.get(o["pubkey"], {}):
                unrecorded.append(f"block {o['pubkey'][:14]} slot {o['slot']}")
        elif o["target"] not in votes.get(o["pubkey"], {}):
            unrecorded.append(f"attestation {o['pubkey'][:14]} target {o['target']}")

with urllib.request.urlopen(bn + "/eth/v1/beacon/states/head/validators", timeout=30) as r:
    validators = json.load(r)["data"]
slashed = [v["index"] for v in validators if v["validator"]["slashed"]]

result = {
    "history files": files,
    "keys with blocks": len(blocks),
    "blocks recorded": sum(len(s) for s in blocks.values()),
    "keys with attestations": len(votes),
    "attestations recorded": sum(len(t) for t in votes.values()),
    "slashable pairs in the log": violations[:20],
    "rogue signatures": len(obtained),
    "rogue signatures missing from the log": unrecorded[:20],
    "validators on chain": len(validators),
    "validators slashed on chain": slashed,
}
print(json.dumps(result, indent=1))
sys.exit(1 if violations or unrecorded or slashed else 0)
