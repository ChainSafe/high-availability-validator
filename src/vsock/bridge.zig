//! Copies bytes both ways between two stream sockets until both directions end.
//!
//! Node cannot adopt an `AF_VSOCK` descriptor: libuv only accepts `AF_INET`, `AF_INET6` and
//! `AF_UNIX` stream sockets.
//! Source: https://github.com/libuv/libuv/blob/v1.52.1/src/unix/tty.c (`uv_guess_handle`)
//!
//! So each vsock connection is bridged to one end of a unix socket pair, and Node adopts the
//! other end as an ordinary `net.Socket`. The bridge never inspects the bytes.

const std = @import("std");
const sys = @import("sys.zig");

const fd_t = sys.fd_t;

/// One blocking thread per direction, so a stalled direction never blocks the other.
const buffer_size = 16 * 1024;
// glibc places static TLS on pthread stacks. Zig's runtime alone needs about
// 256 KiB of TLS in standalone binaries, before the pump's buffer and call frames.
const stack_size = 1024 * 1024;

comptime {
    std.debug.assert(stack_size >= buffer_size * 4);
}

const Bridge = struct {
    allocator: std.mem.Allocator,
    /// Descriptor adopted from the caller: the vsock (or other remote) connection.
    remote: fd_t,
    /// Descriptor adopted from the caller: the bridge end of the unix socket pair.
    local: fd_t,
    /// Running directions. The last one to finish closes both descriptors.
    refs: std.atomic.Value(u8) = .init(2),

    fn release(self: *Bridge) void {
        const before = self.refs.fetchSub(1, .acq_rel);
        std.debug.assert(before >= 1);
        if (before != 1) return;
        sys.close(self.remote);
        sys.close(self.local);
        self.allocator.destroy(self);
    }

    /// Wakes the other direction: its blocked read returns end of stream.
    fn abort(self: *Bridge) void {
        sys.shutdown(self.remote, .both);
        sys.shutdown(self.local, .both);
    }
};

const Direction = enum { remote_to_local, local_to_remote };

/// Starts bridging `remote` and `local`.
///
/// On success the bridge owns both descriptors and closes them when both directions have
/// ended. On error the caller still owns both.
pub fn start(allocator: std.mem.Allocator, remote: fd_t, local: fd_t) !void {
    std.debug.assert(remote >= 0 and local >= 0 and remote != local);

    const bridge = try allocator.create(Bridge);
    errdefer allocator.destroy(bridge);
    bridge.* = .{ .allocator = allocator, .remote = remote, .local = local };

    const config: std.Thread.SpawnConfig = .{ .stack_size = stack_size };
    const first = try std.Thread.spawn(config, pump, .{ bridge, Direction.remote_to_local });
    first.detach();

    // From here the first thread shares ownership, so failure can no longer return the
    // descriptors to the caller: tear the bridge down instead and report success.
    errdefer comptime unreachable;
    const second = std.Thread.spawn(config, pump, .{ bridge, Direction.local_to_remote }) catch {
        bridge.abort();
        bridge.release();
        return;
    };
    second.detach();
}

fn pump(bridge: *Bridge, direction: Direction) void {
    defer bridge.release();

    const from, const to = switch (direction) {
        .remote_to_local => .{ bridge.remote, bridge.local },
        .local_to_remote => .{ bridge.local, bridge.remote },
    };

    var buf: [buffer_size]u8 = undefined;
    while (true) {
        if (direction == .remote_to_local) {
            // The other pump may already have exited on a half-close. Keep watching
            // Node's socket so a later destroy also wakes an idle remote read.
            var fds = [_]std.c.pollfd{
                .{ .fd = from, .events = std.c.POLL.IN, .revents = 0 },
                .{ .fd = bridge.local, .events = 0, .revents = 0 },
            };
            sys.poll(&fds, -1) catch return bridge.abort();
            if (fds[1].revents != 0) return bridge.abort();
            if (fds[0].revents == 0) continue;
        }
        const n = sys.read(from, &buf) catch return bridge.abort();
        if (n == 0) break;
        sys.writeAll(to, buf[0..n]) catch return bridge.abort();
    }

    // End of stream. If Node closed its socket outright, nothing will read what the remote
    // still sends: end both directions. Otherwise pass the half-close on.
    if (direction == .local_to_remote and sys.peerClosed(from)) return bridge.abort();
    sys.shutdown(to, .write);
}

test {
    _ = @import("bridge_test.zig");
}
