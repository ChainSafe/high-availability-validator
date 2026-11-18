//! Unix socket fixtures: the bridge and listener are address-family agnostic, so tests
//! exercise them without a vsock transport.

const std = @import("std");
const c = std.c;
const sys = @import("sys.zig");

var counter: std.atomic.Value(u32) = .init(0);

pub const Address = struct {
    un: c.sockaddr.un,

    /// Unique socket path under `/tmp`.
    pub fn init() Address {
        var un = std.mem.zeroes(c.sockaddr.un);
        un.family = c.AF.UNIX;
        const id = counter.fetchAdd(1, .monotonic);
        const path = std.fmt.bufPrintZ(&un.path, "/tmp/hav-vsock-{d}-{d}.sock", .{ c.getpid(), id }) catch unreachable;
        if (@hasField(c.sockaddr.un, "len")) un.len = @intCast(@sizeOf(c.sockaddr.un));
        _ = c.unlink(path.ptr);
        return .{ .un = un };
    }

    pub fn deinit(self: *const Address) void {
        _ = c.unlink(@ptrCast(&self.un.path));
    }

    pub fn ptr(self: *const Address) *const c.sockaddr {
        return @ptrCast(&self.un);
    }

    pub const len: c.socklen_t = @sizeOf(c.sockaddr.un);
};

/// Reads until `buf` is full; fails on an early end of stream.
pub fn readExact(fd: sys.fd_t, buf: []u8) !void {
    var got: usize = 0;
    while (got < buf.len) {
        const n = try sys.read(fd, buf[got..]);
        if (n == 0) return error.EndOfStream;
        got += n;
    }
}

/// Deterministic test payload.
pub fn fill(buf: []u8, seed: u8) void {
    for (buf, 0..) |*byte, i| byte.* = @truncate(i *% 31 +% seed);
}
