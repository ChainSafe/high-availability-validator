#!/usr/bin/env python3
"""Direct AF_VSOCK qualification. Run on the disposable parent as root.

Every check writes its own JSON evidence; failures do not skip independent checks.
The HTTP probe uses its native bridge; raw port 9001 bypasses the 16 KiB bridge.
"""
import argparse
import concurrent.futures
import ctypes
import hashlib
import http.client
import json
import os
from pathlib import Path
import socket
import struct
import threading
import time

MAGIC = 0x4E495452
SIZES = [16 * 1024, 64 * 1024, 1024 * 1024, 4 * 1024 * 1024]
LIBC = ctypes.CDLL(None, use_errno=True)
LIBC.setsockopt.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint]
LIBC.setsockopt.restype = ctypes.c_int


def reset_on_close(stream):
    # AL2023 Python 3.9's AF_VSOCK branch rejects Python buffer-valued options.
    # Call Linux setsockopt directly to pass the actual struct linger unchanged.
    linger = ctypes.create_string_buffer(struct.pack("ii", 1, 0))
    if LIBC.setsockopt(stream.fileno(), socket.SOL_SOCKET, socket.SO_LINGER, linger, 8):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


class VsockHttp(http.client.HTTPConnection):
    def __init__(self, cid, port=9000):
        super().__init__("probe", port, timeout=15)
        self.cid = cid

    def connect(self):
        self.sock = socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect((self.cid, self.port))


def http(cid, path, body=None):
    client = VsockHttp(cid)
    try:
        client.request("GET" if body is None else "POST", path, body=body)
        response = client.getresponse()
        data = response.read(9 * 1024 * 1024)
        if response.status != 200:
            raise RuntimeError(f"HTTP {response.status}: {data[:500]!r}")
        return data, dict(response.getheaders())
    finally:
        client.close()


def snapshot(cid, path):
    return json.loads(http(cid, path)[0])


def deterministic(n, seed):
    return b"".join(hashlib.sha256(seed + struct.pack(">I", i)).digest() for i in range((n + 31) // 32))[:n]


def raw_pattern(n, seed):
    return bytes((seed + i + (i >> 8) * 13 + (i >> 16) * 71 + (i >> 24) * 19) & 255 for i in range(n))


def receive(stream, n):
    result = bytearray()
    while len(result) < n:
        data = stream.recv(n - len(result))
        if not data:
            raise EOFError(f"{len(result)}/{n} bytes received")
        result.extend(data)
    return bytes(result)


def raw(cid, op, data, seed):
    with socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM) as stream:
        stream.settimeout(15)
        stream.connect((cid, 9001))
        stream.sendall(struct.pack(">IIII", MAGIC, op, len(data), seed))
        first = None
        if op == 2:
            first = stream.send(data)
            if first < len(data):
                stream.sendall(data[first:])
        header = struct.unpack(">IIII", receive(stream, 16))
        if header != (MAGIC, op, len(data), 0):
            raise ValueError(f"Raw reply mismatch: {header}")
        received = receive(stream, len(data)) if op == 1 else data
        expected = hashlib.sha256(data).hexdigest()
        observed = hashlib.sha256(received).hexdigest()
        return {"bytes": len(data), "expectedSha256": expected, "observedSha256": observed,
                "firstParentSend": first, "enclaveByteMismatches": header[3], "ok": expected == observed}


def save(directory, name, value):
    (directory / name).write_text(json.dumps(value, indent=2) + "\n")


def after_workload(args, name):
    for kind in ("kernel", "kmsg"):
        try:
            value = snapshot(args.cid, "/" + kind)
        except Exception as error:
            value = {"error": str(error)}
        save(args.output, kind + "-" + name + ".json", value)


def baseline(args):
    paths = {"info": "/", "kernel": "/kernel", "kmsg": "/kmsg",
             "attestation": "/attest?nonce=" + args.nonce,
             "tcp-kms": "/tcp?host=kms.us-east-2.amazonaws.com&port=443",
             "ntp-amazon": "/udp?host=169.254.169.123&port=123",
             "nts-reachability": "/tcp?host=time.cloudflare.com&port=4460",
             "ntp-cloudflare": "/udp?host=time.cloudflare.com&port=123"}
    for name, path in paths.items():
        try:
            result = snapshot(args.cid, path)
        except Exception as error:
            result = {"error": str(error)}
        save(args.output, name + ".json", result)
        print(name, "error" if "error" in result else "recorded", flush=True)


def payloads(args):
    rows = []
    for n in SIZES:
        for repetition in range(args.repetitions):
            seed = struct.pack(">I", repetition + 1)
            expected = deterministic(n, seed)
            digest = hashlib.sha256(expected).hexdigest()
            raw_data = raw_pattern(n, repetition + 1)
            for transport in ("http-down", "http-up", "raw-down", "raw-up"):
                started = time.monotonic()
                row = {"transport": transport, "bytes": n, "repetition": repetition}
                try:
                    if transport == "http-down":
                        data, headers = http(args.cid, f"/bytes?n={n}&seed={seed.hex()}")
                        observed = hashlib.sha256(data).hexdigest()
                        row.update(expectedSha256=digest, observedSha256=observed, advertisedSha256=headers.get("x-sha256"),
                                   receivedBytes=len(data), ok=(observed == digest == headers.get("x-sha256") and len(data) == n))
                    elif transport == "http-up":
                        result = json.loads(http(args.cid, "/bytes", expected)[0])
                        row.update(expectedSha256=digest, response=result, ok=(result.get("sha256") == digest and result.get("bytes") == n))
                    else:
                        row.update(raw(args.cid, 1 if transport == "raw-down" else 2, raw_data, repetition + 1))
                except Exception as error:
                    row.update(ok=False, error=str(error))
                row["elapsedS"] = time.monotonic() - started
                rows.append(row)
                # Keep partial evidence even if a later test loses the enclave.
                save(args.output, "payloads.json", rows)
                print(transport, n, repetition, row["ok"], flush=True)
    after_workload(args, "payloads")


def pressure(args, flood=False):
    stop = threading.Event()
    counts = {"connections": 0, "errors": 0, "resetCloses": 0, "uploadBytesAccepted": 0}
    lock = threading.Lock()
    started = time.monotonic()

    def worker(index):
        connections = errors = resets = uploaded = 0
        upload = bytes(8 * 1024 * 1024) if not flood else b""
        while not stop.is_set():
            try:
                with socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM) as stream:
                    stream.settimeout(0.2)
                    port = 20000 + (connections % 1024) if flood else 9001
                    stream.connect((args.cid, port))
                    if not flood:
                        op = 1 if (connections + index) % 2 else 2
                        stream.sendall(struct.pack(">IIII", MAGIC, op, 8 * 1024 * 1024, index))
                        reset_on_close(stream)
                        if op == 2:
                            uploaded += stream.send(upload)
                        # Stop readers, then reset/reconnect. Receive queues are not drained here.
                        time.sleep(0.05)
                        resets += 1
            except OSError:
                errors += 1
            connections += 1
        with lock:
            counts["connections"] += connections
            counts["errors"] += errors
            counts["resetCloses"] += resets
            counts["uploadBytesAccepted"] += uploaded

    samples = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=64) as pool:
        futures = [pool.submit(worker, i) for i in range(64)]
        try:
            while time.monotonic() - started < args.seconds:
                sample = {"elapsedS": time.monotonic() - started}
                try:
                    state = snapshot(args.cid, "/kernel")
                    sample["meminfo"] = state["meminfo"]
                    sample["ok"] = True
                except Exception as error:
                    sample.update(ok=False, error=str(error))
                samples.append(sample)
                time.sleep(0.5)
        finally:
            stop.set()
        for future in futures:
            future.result(timeout=20)
    recovery = []
    for _ in range(5):
        try:
            data = raw_pattern(64 * 1024, 42)
            recovery.append({"down": raw(args.cid, 1, data, 42), "up": raw(args.cid, 2, data, 42)})
        except Exception as error:
            recovery.append({"error": str(error)})
        time.sleep(1)
    result = {"durationS": time.monotonic() - started, "workers": 64, "counts": counts,
              "samples": samples, "recovery": recovery,
              "limitation": "Userspace sockets cannot force the parent kernel to stop processing virtqueue replies."}
    save(args.output, "flood.json" if flood else "saturation.json", result)
    after_workload(args, "flood" if flood else "saturation")
    print(json.dumps({"counts": counts, "samples": len(samples), "recovery": recovery}), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["baseline", "payloads", "saturation", "flood"])
    parser.add_argument("--cid", type=int, default=16)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--nonce", default="0123456789abcdef")
    parser.add_argument("--repetitions", type=int, default=10)
    parser.add_argument("--seconds", type=int, default=30)
    args = parser.parse_args()
    assert 1 <= args.repetitions <= 100 and 1 <= args.seconds <= 120
    args.output.mkdir(parents=True, exist_ok=True)
    if args.mode == "baseline": baseline(args)
    elif args.mode == "payloads": payloads(args)
    else: pressure(args, flood=args.mode == "flood")


if __name__ == "__main__":
    main()
