//! Thin libc socket helpers shared by the bridge and the vsock entry points.
//!
//! Every helper retries `EINTR` where POSIX allows it and maps `errno` to `Error`.

const std = @import("std");
const builtin = @import("builtin");
const c = std.c;

pub const fd_t = c.fd_t;

pub const Error = error{
    AddressInUse,
    AddressNotAvailable,
    ConnectionRefused,
    ConnectionReset,
    Interrupted,
    NetworkUnreachable,
    PermissionDenied,
    SystemResources,
    TimedOut,
    Unsupported,
    Unexpected,
};

const is_linux = builtin.os.tag == .linux;

/// `MSG_NOSIGNAL` where it exists; elsewhere the caller ignores `SIGPIPE` (Node does).
const send_flags: u32 = if (is_linux) c.MSG.NOSIGNAL else 0;

pub fn fromErrno(e: c.E) Error {
    return switch (e) {
        .ADDRINUSE => error.AddressInUse,
        .ADDRNOTAVAIL, .NODEV => error.AddressNotAvailable,
        .CONNREFUSED, .NOENT => error.ConnectionRefused,
        .CONNRESET, .PIPE, .NOTCONN => error.ConnectionReset,
        .INTR => error.Interrupted,
        .NETUNREACH, .HOSTUNREACH, .NETDOWN => error.NetworkUnreachable,
        .ACCES, .PERM => error.PermissionDenied,
        .MFILE, .NFILE, .NOBUFS, .NOMEM => error.SystemResources,
        .TIMEDOUT => error.TimedOut,
        .AFNOSUPPORT, .PROTONOSUPPORT, .OPNOTSUPP => error.Unsupported,
        else => error.Unexpected,
    };
}

pub fn close(fd: fd_t) void {
    // The descriptor is released even when close reports `EINTR`; never retry.
    _ = c.close(fd);
}

/// Stream socket with close-on-exec set.
pub fn socket(domain: u32) Error!fd_t {
    const sock_type: u32 = if (is_linux) c.SOCK.STREAM | c.SOCK.CLOEXEC else c.SOCK.STREAM;
    const fd = c.socket(domain, sock_type, 0);
    if (fd < 0) return fromErrno(c.errno(fd));
    errdefer close(fd);
    if (!is_linux) try setCloexec(fd);
    return fd;
}

/// Connected pair of unix stream sockets with close-on-exec set.
pub fn socketpair() Error![2]fd_t {
    const sock_type: u32 = if (is_linux) c.SOCK.STREAM | c.SOCK.CLOEXEC else c.SOCK.STREAM;
    var pair: [2]fd_t = undefined;
    const rc = c.socketpair(c.AF.UNIX, sock_type, 0, &pair);
    if (rc != 0) return fromErrno(c.errno(rc));
    errdefer {
        close(pair[0]);
        close(pair[1]);
    }
    if (!is_linux) {
        try setCloexec(pair[0]);
        try setCloexec(pair[1]);
    }
    return pair;
}

fn setCloexec(fd: fd_t) Error!void {
    const rc = c.fcntl(fd, c.F.SETFD, @as(c_int, c.FD_CLOEXEC));
    if (rc < 0) return fromErrno(c.errno(rc));
}

pub fn connect(fd: fd_t, addr: *const c.sockaddr, len: c.socklen_t) Error!void {
    const rc = c.connect(fd, addr, len);
    if (rc != 0) return fromErrno(c.errno(rc));
}

pub fn bind(fd: fd_t, addr: *const c.sockaddr, len: c.socklen_t) Error!void {
    const rc = c.bind(fd, addr, len);
    if (rc != 0) return fromErrno(c.errno(rc));
}

pub fn listen(fd: fd_t, backlog: u31) Error!void {
    const rc = c.listen(fd, backlog);
    if (rc != 0) return fromErrno(c.errno(rc));
}

/// Accepted connection with close-on-exec set.
pub fn accept(fd: fd_t) Error!fd_t {
    while (true) {
        const conn = if (is_linux) c.accept4(fd, null, null, c.SOCK.CLOEXEC) else c.accept(fd, null, null);
        if (conn < 0) {
            const e = c.errno(conn);
            if (e == .INTR) continue;
            return fromErrno(e);
        }
        errdefer close(conn);
        if (!is_linux) try setCloexec(conn);
        return conn;
    }
}

/// Bytes read; 0 at end of stream.
pub fn read(fd: fd_t, buf: []u8) Error!usize {
    while (true) {
        const n = c.read(fd, buf.ptr, buf.len);
        if (n < 0) {
            const e = c.errno(n);
            if (e == .INTR) continue;
            return fromErrno(e);
        }
        return @intCast(n);
    }
}

pub fn writeAll(fd: fd_t, bytes: []const u8) Error!void {
    var sent: usize = 0;
    while (sent < bytes.len) {
        const n = c.send(fd, bytes.ptr + sent, bytes.len - sent, send_flags);
        if (n < 0) {
            const e = c.errno(n);
            if (e == .INTR) continue;
            return fromErrno(e);
        }
        sent += @intCast(n);
    }
}

pub const Shutdown = enum { write, both };

pub fn shutdown(fd: fd_t, how: Shutdown) void {
    // Failure means the socket is already shut down or closed by the peer.
    _ = c.shutdown(fd, switch (how) {
        .write => c.SHUT.WR,
        .both => c.SHUT.RDWR,
    });
}

/// Waits until one descriptor has an event. `timeout_ms` < 0 waits forever.
pub fn poll(fds: []c.pollfd, timeout_ms: i32) Error!void {
    while (true) {
        const rc = c.poll(fds.ptr, @intCast(fds.len), timeout_ms);
        if (rc < 0) {
            const e = c.errno(rc);
            if (e == .INTR) continue;
            return fromErrno(e);
        }
        return;
    }
}

/// True when the peer of a unix stream socket closed its descriptor, as opposed to
/// shutting down only its write side.
///
/// Linux reports `POLLHUP` once both directions are shut down, which a peer close causes.
/// Source: https://github.com/torvalds/linux/blob/v6.12/net/unix/af_unix.c#L3224-L3227
pub fn peerClosed(fd: fd_t) bool {
    var fds = [_]c.pollfd{.{ .fd = fd, .events = 0, .revents = 0 }};
    poll(&fds, 0) catch return true;
    return fds[0].revents & (c.POLL.HUP | c.POLL.ERR | c.POLL.NVAL) != 0;
}

pub fn sleepMs(ms: u31) void {
    var none: [0]c.pollfd = .{};
    poll(&none, ms) catch {};
}
