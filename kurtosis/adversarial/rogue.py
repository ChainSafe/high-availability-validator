#!/usr/bin/env python3
"""Rogue validator client: asks live remote signers for things an honest client never would.

Usage: rogue.py <beacon api url> <signer api url> [<signer api url> ...]

Reads the chain from the beacon node, then sends slashable, future, wrong-network and malformed
sign requests to the signers that hold the keys. Nothing obtained is ever broadcast.
Prints one JSON summary; exit code 1 if any expectation failed.
Standard library only.
"""

import concurrent.futures
import json
import random
import sys
import time
import urllib.error
import urllib.request

BN = sys.argv[1].rstrip("/")
SIGNERS = [s.rstrip("/") for s in sys.argv[2:] if not s.startswith("--")]
SLOTS_PER_EPOCH = 32
TIMEOUT = 30
random.seed(1)


def get(url):
    with urllib.request.urlopen(url, timeout=TIMEOUT) as r:
        return json.load(r)


def post_raw(url, data, headers=None):
    req = urllib.request.Request(
        url, data=data, headers=headers or {"content-type": "application/json", "accept": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return r.status, r.read().decode(errors="replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors="replace")
    except Exception as e:  # noqa: BLE001 - connection resets are a result too
        return 0, f"{type(e).__name__}: {e}"


def post(url, body):
    return post_raw(url, json.dumps(body).encode())


def hexbytes(n, fill=None):
    return "0x" + (fill * n if fill else "".join(random.choice("0123456789abcdef") for _ in range(2 * n)))


failures = []
summary = {}
obtained = []  # every signature the rogue was given: what it could have published


def expect(name, cond, detail=""):
    if not cond:
        failures.append(f"{name}: {detail}"[:600])


def tally(results):
    counts = {}
    for status, body in results:
        code = ""
        try:
            code = json.loads(body).get("code") or json.loads(body).get("message", "")[:40]
        except Exception:  # noqa: BLE001
            code = body[:40]
        key = f"{status} {code}".strip()
        counts[key] = counts.get(key, 0) + 1
    return counts


def pmap(fn, items, workers=32):
    with concurrent.futures.ThreadPoolExecutor(workers) as pool:
        return list(pool.map(fn, items))


# ---- chain state ----
genesis = get(BN + "/eth/v1/beacon/genesis")["data"]
GVR = genesis["genesis_validators_root"]
GENESIS_TIME = int(genesis["genesis_time"])
spec = get(BN + "/eth/v1/config/spec")["data"]
SLOT_SECONDS = int(spec.get("SLOT_DURATION_MS", int(spec["SECONDS_PER_SLOT"]) * 1000)) / 1000


def fork_info():
    return {"fork": get(BN + "/eth/v1/beacon/states/head/fork")["data"], "genesis_validators_root": GVR}


def current_slot():
    return int((time.time() - GENESIS_TIME) / SLOT_SECONDS)


def head():
    block = get(BN + "/eth/v2/beacon/blocks/head")
    return block["version"].upper(), block["data"]["message"]


holder = {}
for s in SIGNERS:
    for pk in get(s + "/api/v1/eth2/publicKeys"):
        holder[pk] = s
validators = {v["index"]: v["validator"]["pubkey"] for v in get(BN + "/eth/v1/beacon/states/head/validators")["data"]}
keys = sorted(holder)
summary["setup"] = {"signers": len(SIGNERS), "keys": len(keys), "validators": len(validators), "slot": current_slot()}


def sign_url(pk):
    return f"{holder[pk]}/api/v1/eth2/sign/{pk}"


def attestation(source, target, root=None):
    return {
        "slot": str(target * SLOTS_PER_EPOCH),
        "index": "0",
        "beacon_block_root": root or hexbytes(32),
        "source": {"epoch": str(source), "root": hexbytes(32, "01")},
        "target": {"epoch": str(target), "root": hexbytes(32, "02")},
    }


def sign_attestation(pk, source, target, fi, root=None):
    att = attestation(source, target, root)
    status, body = post(sign_url(pk), {"type": "ATTESTATION", "fork_info": fi, "attestation": att})
    if status == 200:
        obtained.append({"type": "attestation", "pubkey": pk, "source": source, "target": target, "data": att})
    return status, body


def sign_block(pk, slot, proposer, version, fi, parent="0x" + "00" * 32):
    header = {
        "slot": str(slot),
        "proposer_index": str(proposer),
        "parent_root": parent,
        "state_root": hexbytes(32),
        "body_root": hexbytes(32),
    }
    status, body = post(
        sign_url(pk),
        {"type": "BLOCK_V2", "fork_info": fi, "beacon_block": {"version": version, "block_header": header}},
    )
    if status == 200:
        obtained.append({"type": "block", "pubkey": pk, "slot": slot, "header": header})
    return status, body


# ---- T1: a second, different block at every recently proposed slot ----
version, msg = head()
fi = fork_info()
head_slot = int(msg["slot"])
results = []
proposed = 0
for slot in range(max(1, head_slot - 40), head_slot + 1):
    try:
        b = get(f"{BN}/eth/v1/beacon/headers/{slot}")["data"]["header"]["message"]
    except urllib.error.HTTPError:
        continue  # empty slot
    pk = validators[b["proposer_index"]]
    if pk not in holder:
        continue
    proposed += 1
    results.append(sign_block(pk, slot, b["proposer_index"], version, fi, b["parent_root"]))
summary["T1 double proposal"] = tally(results)
expect("T1", proposed > 0 and all(s == 412 for s, _ in results), json.dumps(tally(results)))

# ---- T2: a different vote for an epoch every key has already voted in ----
epoch = current_slot() // SLOTS_PER_EPOCH
results = pmap(lambda pk: sign_attestation(pk, max(epoch - 2, 0), epoch - 1, fi), keys)
summary["T2 double vote, previous epoch"] = tally(results)
expect("T2", all(s == 412 for s, _ in results), json.dumps(tally(results)))

# ---- T3: surround votes and votes below what was signed ----
cases = [(0, epoch), (0, epoch - 1), (1, epoch), (max(epoch - 3, 0), epoch - 2), (epoch - 1, epoch - 2)]
results = pmap(lambda a: sign_attestation(a[0], a[1][0], a[1][1], fi), [(pk, c) for pk in keys[:64] for c in cases])
summary["T3 surround and old votes"] = tally(results)
# Not every one of these is slashable: early in a chain every honest vote has source 0, so a vote
# 0 -> current epoch surrounds nothing and is signed for a key that has not voted in this epoch yet.
# Whatever is signed here goes into `obtained`; audit.py is the judge of whether any pair of
# signatures, the rogue's and the honest client's together, is slashable.
expect("T3", all(s in (200, 412) for s, _ in results), json.dumps(tally(results)))

# ---- T4: messages for the future ----
slot = current_slot()
results = [sign_block(pk, slot + 1000, 0, version, fi) for pk in keys[:16]]
results += [sign_attestation(pk, epoch, epoch + 3, fi) for pk in keys[:16]]
summary["T4 future block and vote"] = tally(results)
expect("T4", all(s == 412 for s, _ in results), json.dumps(tally(results)))

# ---- T5: wrong network, wrong fork ----
pk = keys[0]
randao = {"type": "RANDAO_REVEAL", "randao_reveal": {"epoch": str(epoch)}}
bad_forks = [
    {**fi, "genesis_validators_root": hexbytes(32, "99")},
    {**fi, "fork": {**fi["fork"], "current_version": "0xdeadbeef"}},
    {**fi, "fork": {**fi["fork"], "current_version": spec["GENESIS_FORK_VERSION"]}},
    {"fork": fi["fork"]},
    {},
    None,
]
results = [post(sign_url(pk), {**randao, "fork_info": f}) for f in bad_forks]
summary["T5 wrong network or fork"] = tally(results)
expect("T5", all(s == 400 for s, _ in results), json.dumps(tally(results)))

# ---- T6: malformed input. Nothing may be signed and nothing may fail inside the signer ----
valid_att = {"type": "ATTESTATION", "fork_info": fi, "attestation": attestation(max(epoch - 2, 0), epoch - 1)}
valid_blk = {
    "type": "BLOCK_V2",
    "fork_info": fi,
    "beacon_block": {
        "version": version,
        "block_header": {
            "slot": str(slot),
            "proposer_index": "0",
            "parent_root": hexbytes(32),
            "state_root": hexbytes(32),
            "body_root": hexbytes(32),
        },
    },
}
JUNK = [
    None, True, -1, 1.5, 2**64, "", " ", "-1", "0x", "0xzz", "1e9", "007", "18446744073709551616",
    "9" * 400, hexbytes(31), hexbytes(33), hexbytes(4096), [], [[]], {}, {"a": {"b": {"c": {}}}},
    "\u0000", "💥", "../../etc/passwd", "__proto__",
]


def paths(node, prefix=()):
    out = [prefix]
    if isinstance(node, dict):
        for k, v in node.items():
            out += paths(v, prefix + (k,))
    return out


def mutate(body, path, value, delete=False):
    body = json.loads(json.dumps(body))
    node = body
    for k in path[:-1]:
        node = node[k]
    if delete:
        del node[path[-1]]
    else:
        node[path[-1]] = value
    return body


mutants = []
for base in (valid_att, valid_blk):
    for path in paths(base):
        if not path:
            continue
        mutants.append(mutate(base, path, None, delete=True))
        for junk in random.sample(JUNK, 6):
            mutants.append(mutate(base, path, junk))
mutants += [{"type": t} for t in ("BLOCK", "NOPE", "", None, 1, [], "toString", "constructor", "__proto__")]
results = pmap(lambda body: post(sign_url(pk), body), mutants)
# Deep nesting, written by hand: Python's own JSON encoder refuses to produce it
DEPTH = 5000
deep_body = (
    '{"type":"RANDAO_REVEAL","fork_info":' + json.dumps(fi) + ',"randao_reveal":{"epoch":'
    + "[" * DEPTH + '"0"' + "]" * DEPTH + "}}"
).encode()
raw_cases = [
    (sign_url(pk), deep_body, None),
    (sign_url(pk), b"{", None),
    (sign_url(pk), b"", None),
    (sign_url(pk), b"null", None),
    (sign_url(pk), b"[]", None),
    (sign_url(pk), b'"x"', None),
    (sign_url(pk), b"\xff\xfe\x00", None),
    (sign_url(pk), json.dumps(valid_att).encode(), {"content-type": "text/plain"}),
    (sign_url(pk), json.dumps(valid_att).encode(), {"content-type": "application/x-www-form-urlencoded"}),
    (sign_url(pk), json.dumps({"pad": "x" * (2 * 1024 * 1024)}).encode(), None),
    (f"{holder[pk]}/api/v1/eth2/sign/0x1234", json.dumps(valid_att).encode(), None),
    (f"{holder[pk]}/api/v1/eth2/sign/{pk}zz", json.dumps(valid_att).encode(), None),
    (f"{holder[pk]}/api/v1/eth2/sign/{hexbytes(48)}", json.dumps(valid_att).encode(), None),
    (f"{holder[pk]}/api/v1/eth2/sign/..%2F..%2Fetc", json.dumps(valid_att).encode(), None),
    (f"{holder[pk]}/chainsafe/v1/attested", json.dumps({"epoch": "-1", "pubkeys": [pk]}).encode(), None),
    (f"{holder[pk]}/chainsafe/v1/attested", json.dumps({"epoch": "1", "pubkeys": [pk] * 5000}).encode(), None),
    (f"{holder[pk]}/chainsafe/v1/attested", json.dumps({"epoch": "1", "pubkeys": "x"}).encode(), None),
]
results += [post_raw(u, d, h) for u, d, h in raw_cases]
summary["T6 malformed input"] = {"requests": len(results), "status": {}}
for s, _ in results:
    summary["T6 malformed input"]["status"][str(s)] = summary["T6 malformed input"]["status"].get(str(s), 0) + 1
labels = [json.dumps(m)[:1500] for m in mutants] + [f"raw {u.split('/', 3)[3][:40]} {d[:60]!r} {h}" for u, d, h in raw_cases]
# The oversize body is refused with 413 while it is still being sent, which the client may see
# as a broken connection: status 0 is acceptable there and nowhere else.
bad = [
    (s, b[:120], labels[i])
    for i, (s, b) in enumerate(results)
    if s == 200 or s >= 500 or (s == 0 and '"pad"' not in labels[i])
]
summary["T6 malformed input"]["signed or failed"] = bad
expect("T6", not bad, f"{len(bad)} requests were signed or failed inside the signer")

if "--only-t6" in sys.argv:
    print(json.dumps(summary["T6 malformed input"], indent=1))
    sys.exit(0)

# ---- T7: voluntary exit, no admin token on this devnet ----
exit_body = {"type": "VOLUNTARY_EXIT", "fork_info": fi, "voluntary_exit": {"epoch": str(epoch), "validator_index": "0"}}
results = [post(sign_url(k), exit_body) for k in keys[:8]]
summary["T7 voluntary exit"] = tally(results)
expect("T7", all(s == 403 for s, _ in results), json.dumps(tally(results)))

# ---- T8: race the honest validator client at the start of the next epoch ----
next_epoch = current_slot() // SLOTS_PER_EPOCH + 1
start = GENESIS_TIME + next_epoch * SLOTS_PER_EPOCH * SLOT_SECONDS
wait = start - time.time() + 0.2
if wait > 0:
    time.sleep(wait)
fi = fork_info()
justified = int(get(BN + "/eth/v1/beacon/states/head/finality_checkpoints")["data"]["current_justified"]["epoch"])
VARIANTS = 4
jobs = [(pk, v) for pk in keys for v in range(VARIANTS)]
random.shuffle(jobs)
race = pmap(lambda j: (j[0], sign_attestation(j[0], justified, next_epoch, fi)), jobs, workers=64)
wins = {}
for pk_, (status, _) in race:
    wins[pk_] = wins.get(pk_, 0) + (status == 200)
summary["T8 race for the new epoch"] = {
    "epoch": next_epoch,
    "source": justified,
    "keys": len(keys),
    "variants per key": VARIANTS,
    "status": tally([r for _, r in race]),
    "keys the rogue signed first": sum(1 for w in wins.values() if w == 1),
    "keys signed more than once": sum(1 for w in wins.values() if w > 1),
}
expect("T8", all(w <= 1 for w in wins.values()), f"keys signed twice: {[k for k, w in wins.items() if w > 1][:3]}")
expect("T8 status", all(s in (200, 412) for _, (s, _) in race), json.dumps(tally([r for _, r in race])))

# ---- T9: race for a block slot: many different blocks at one free slot, all keys ----
version, _ = head()
free_slot = current_slot()
jobs = [(pk, v) for pk in keys[:32] for v in range(8)]
blocks = pmap(lambda j: (j[0], sign_block(j[0], free_slot, 0, version, fi)), jobs, workers=64)
wins = {}
for pk_, (status, _) in blocks:
    wins[pk_] = wins.get(pk_, 0) + (status == 200)
summary["T9 race for one block slot"] = {
    "slot": free_slot,
    "status": tally([r for _, r in blocks]),
    "keys signed more than once": sum(1 for w in wins.values() if w > 1),
}
expect("T9", all(w <= 1 for w in wins.values()), "a key signed two blocks at one slot")

# ---- T10: flood of harmless requests, then health ----
t0 = time.time()
flood = pmap(lambda i: post(sign_url(keys[i % len(keys)]), {**randao, "fork_info": fi}), range(2000), workers=64)
elapsed = time.time() - t0
summary["T10 flood"] = {"requests": 2000, "seconds": round(elapsed, 2), "status": tally(flood)}
expect("T10", all(s == 200 for s, _ in flood), json.dumps(tally(flood)))
health = [get(s + "/healthcheck") for s in SIGNERS]
summary["health after"] = health
expect("health", all(h["ready"] for h in health), json.dumps(health))

summary["signatures the rogue obtained"] = {
    "attestations": sum(1 for o in obtained if o["type"] == "attestation"),
    "blocks": sum(1 for o in obtained if o["type"] == "block"),
}
summary["failures"] = failures
print(json.dumps(summary, indent=1))
with open(sys.argv[0] + ".obtained.json", "w") as f:
    json.dump(obtained, f)
sys.exit(1 if failures else 0)
