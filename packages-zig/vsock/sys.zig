//! Thin libc socket helpers shared by the bridge and the vsock entry points.
//!
//! Every helper retries `EINTR` where POSIX allows it and maps `errno` to `Error`.

const std = @import("std");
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

/// A separately owned descriptor for the same socket, with close-on-exec set.
pub fn duplicate(fd: fd_t) Error!fd_t {
    while (true) {
        const copy = c.fcntl(fd, c.F.DUPFD_CLOEXEC, @as(c_int, 0));
        if (copy >= 0) return copy;
        const e = c.errno(copy);
        if (e != .INTR) return fromErrno(e);
    }
}

/// Stream socket with close-on-exec set.
pub fn socket(domain: u32) Error!fd_t {
    const fd = c.socket(domain, c.SOCK.STREAM | c.SOCK.CLOEXEC, 0);
    if (fd < 0) return fromErrno(c.errno(fd));
    return fd;
}

/// Connected pair of unix stream sockets with close-on-exec set.
pub fn socketpair() Error![2]fd_t {
    var pair: [2]fd_t = undefined;
    const rc = c.socketpair(c.AF.UNIX, c.SOCK.STREAM | c.SOCK.CLOEXEC, 0, &pair);
    if (rc != 0) return fromErrno(c.errno(rc));
    return pair;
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
        const conn = c.accept4(fd, null, null, c.SOCK.CLOEXEC);
        if (conn < 0) {
            const e = c.errno(conn);
            if (e == .INTR) continue;
            return fromErrno(e);
        }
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
        const n = c.send(fd, bytes.ptr + sent, bytes.len - sent, c.MSG.NOSIGNAL);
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
