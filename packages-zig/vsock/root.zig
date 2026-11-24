//! `AF_VSOCK` stream connections for Node, delivered as unix socket descriptors.
//!
//! `connect` and `listen` return descriptors that Node adopts with `new net.Socket({fd})`.
//! See `bridge.zig` for why a vsock descriptor cannot be handed to Node directly.

const std = @import("std");
const c = std.c;

const bridge = @import("bridge.zig");
pub const sys = @import("sys.zig");

pub const fd_t = sys.fd_t;
pub const Error = sys.Error || std.mem.Allocator.Error || std.Thread.SpawnError;

/// Source: https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/vm_sockets.h
pub const CID_ANY: u32 = 0xFFFF_FFFF;
pub const CID_HYPERVISOR: u32 = 0;
pub const CID_LOCAL: u32 = 1;
pub const CID_HOST: u32 = 2;

/// This module is built only for Linux. A vsock transport must also be available.
pub const supported = true;

/// Size of one message on a listener's control socket: the descriptor of an accepted
/// connection, little-endian.
pub const control_message_size = 4;

/// Pending connections the kernel queues for a listener.
pub const backlog = 128;

/// Connects to `(cid, port)` and returns the descriptor Node adopts.
///
/// Blocks until the connection is established or refused; call it off the JS thread.
pub fn connect(allocator: std.mem.Allocator, cid: u32, port: u32) Error!fd_t {
    const addr: c.sockaddr.vm = .{ .port = port, .cid = cid, .flags = 0 };
    return connectAddress(allocator, c.AF.VSOCK, @ptrCast(&addr), @sizeOf(c.sockaddr.vm));
}

/// Listens on `(cid, port)` and returns the control descriptor Node adopts.
///
/// For each accepted connection the control socket offers one descriptor as a
/// `control_message_size` message. The reader must duplicate it before acknowledging
/// with one byte (1), and adopt only the duplicate. The listener retains the offered
/// descriptor until acknowledgment or control closure, so unread offers cannot leak.
/// Only one offer is outstanding at a time. Closing the control socket, or only its write
/// side, stops the listener. The listener is closed before the control socket's other end:
/// a reader that half-closes and waits for end of stream knows the address is free.
pub fn listen(allocator: std.mem.Allocator, cid: u32, port: u32) Error!fd_t {
    const addr: c.sockaddr.vm = .{ .port = port, .cid = cid, .flags = 0 };
    return listenAddress(allocator, c.AF.VSOCK, @ptrCast(&addr), @sizeOf(c.sockaddr.vm));
}

/// `connect` for any stream address family.
pub fn connectAddress(
    allocator: std.mem.Allocator,
    family: u32,
    addr: *const c.sockaddr,
    len: c.socklen_t,
) Error!fd_t {
    const remote = try sys.socket(family);
    errdefer sys.close(remote);
    try sys.connect(remote, addr, len);

    const pair = try sys.socketpair();
    errdefer sys.close(pair[0]);
    errdefer sys.close(pair[1]);

    try bridge.start(allocator, remote, pair[1]);
    return pair[0];
}

/// `listen` for any stream address family.
pub fn listenAddress(
    allocator: std.mem.Allocator,
    family: u32,
    addr: *const c.sockaddr,
    len: c.socklen_t,
) Error!fd_t {
    const listener = try sys.socket(family);
    errdefer sys.close(listener);
    try sys.bind(listener, addr, len);
    try sys.listen(listener, backlog);

    const control = try sys.socketpair();
    errdefer sys.close(control[0]);
    errdefer sys.close(control[1]);

    const thread = try std.Thread.spawn(
        .{ .stack_size = accept_stack_size },
        acceptLoop,
        .{ allocator, listener, control[1] },
    );
    thread.detach();
    return control[0];
}

// Leave room for glibc's static TLS as well as the accept loop's call frames.
const accept_stack_size = 1024 * 1024;
/// Pause after an accept failure that may clear by itself, such as descriptor exhaustion.
const accept_retry_ms = 100;

/// Owns `listener` and `control`; runs until the control socket closes or the listener fails.
fn acceptLoop(allocator: std.mem.Allocator, listener: fd_t, control: fd_t) void {
    // Deferred calls run last-first: the listener closes before the control socket. The reader
    // takes the control socket's end of stream as "the address is free again".
    defer sys.close(control);
    defer sys.close(listener);

    while (true) {
        var fds = [_]c.pollfd{
            .{ .fd = listener, .events = c.POLL.IN, .revents = 0 },
            .{ .fd = control, .events = c.POLL.IN, .revents = 0 },
        };
        sys.poll(&fds, -1) catch return;
        // Acknowledgments are consumed below before polling for the next connection.
        if (fds[1].revents != 0) return;
        if (fds[0].revents & c.POLL.IN == 0) return;

        const conn = sys.accept(listener) catch |err| switch (err) {
            // The peer gave up between poll and accept.
            error.ConnectionReset, error.Unexpected => continue,
            error.SystemResources => {
                sys.sleepMs(accept_retry_ms);
                continue;
            },
            else => return,
        };
        const local = bridgeConnection(allocator, conn) catch {
            sys.close(conn);
            continue;
        };
        defer sys.close(local);

        var message: [control_message_size]u8 = undefined;
        std.mem.writeInt(u32, &message, @intCast(local), .little);
        sys.writeAll(control, &message) catch return;
        var ack: [1]u8 = undefined;
        if ((sys.read(control, &ack) catch return) != 1 or ack[0] != 1) return;
    }
}

/// Bridges an accepted connection and returns the descriptor Node adopts.
/// On error the caller still owns `conn`.
fn bridgeConnection(allocator: std.mem.Allocator, conn: fd_t) Error!fd_t {
    const pair = try sys.socketpair();
    errdefer sys.close(pair[0]);
    errdefer sys.close(pair[1]);
    try bridge.start(allocator, conn, pair[1]);
    return pair[0];
}

test {
    _ = @import("bridge.zig");
    _ = @import("root_test.zig");
}
