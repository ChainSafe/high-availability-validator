//! NAPI bindings for `AF_VSOCK` connections.
//!
//! Every function hands Node a unix socket descriptor to adopt with `net.Socket`; the JS
//! wrapper owns it from then on.

const std = @import("std");
const c = std.c;
const zapi = @import("zapi:zapi");
const js = zapi.js;
const napi = zapi.napi;
const vsock = @import("vsock");

pub const supported: bool = vsock.supported;
pub const CID_ANY: u32 = vsock.CID_ANY;
pub const CID_HYPERVISOR: u32 = vsock.CID_HYPERVISOR;
pub const CID_LOCAL: u32 = vsock.CID_LOCAL;
pub const CID_HOST: u32 = vsock.CID_HOST;
pub const CONTROL_MESSAGE_SIZE: u32 = vsock.control_message_size;

const Target = union(enum) {
    vsock: struct { cid: u32, port: u32 },
    unix: c.sockaddr.un,
};

const ConnectTask = struct {
    target: Target,
    /// Set by `compute`; owned by the task until `resolve` hands it to JS.
    fd: ?vsock.fd_t = null,

    pub fn compute(self: *ConnectTask) !void {
        self.fd = switch (self.target) {
            .vsock => |t| try vsock.connect(js.allocator(), t.cid, t.port),
            .unix => |*addr| try vsock.connectAddress(js.allocator(), c.AF.UNIX, @ptrCast(addr), @sizeOf(c.sockaddr.un)),
        };
    }

    pub fn resolve(self: *ConnectTask, _: napi.Env) !js.Number {
        const fd = self.fd.?;
        self.fd = null;
        return js.Number.from(fd);
    }

    pub fn deinit(self: *ConnectTask) void {
        if (self.fd) |fd| vsock.sys.close(fd);
    }
};

/// Connects to `(cid, port)` on the libuv pool. The promise resolves with the descriptor
/// of the connection and rejects with the name of the failure, such as `ConnectionRefused`.
pub fn connect(cid: js.Number, port: js.Number) !js.Value {
    const target: Target = .{ .vsock = .{ .cid = try cid.toU32Exact(), .port = try port.toU32Exact() } };
    return js.spawn(ConnectTask, .{ .target = target }, "vsock.connect");
}

/// Listens on `(cid, port)` and returns the descriptor of the listener's control socket.
/// See `vsock.listen` for the control protocol.
pub fn listen(cid: js.Number, port: js.Number) !js.Number {
    return js.Number.from(try vsock.listen(js.allocator(), try cid.toU32Exact(), try port.toU32Exact()));
}

/// Duplicate an offered descriptor while the control socket is still open, then
/// acknowledge it. The accept thread owns and closes the original descriptor.
pub fn duplicate(fd: js.Number) !js.Number {
    const value = try fd.toU32Exact();
    if (value > std.math.maxInt(vsock.fd_t)) return error.InvalidDescriptor;
    return js.Number.from(try vsock.sys.duplicate(@intCast(value)));
}

/// The same bridge and listener over unix socket paths, so the JS wrapper can be tested on
/// hosts without a vsock transport. Not re-exported by the JS wrapper.
pub const testing = struct {
    pub fn connectUnix(path: js.String) !js.Value {
        return js.spawn(ConnectTask, .{ .target = .{ .unix = try unixAddress(path) } }, "vsock.testing.connectUnix");
    }

    pub fn listenUnix(path: js.String) !js.Number {
        const addr = try unixAddress(path);
        return js.Number.from(try vsock.listenAddress(js.allocator(), c.AF.UNIX, @ptrCast(&addr), @sizeOf(c.sockaddr.un)));
    }
};

fn unixAddress(path: js.String) !c.sockaddr.un {
    var addr = std.mem.zeroes(c.sockaddr.un);
    addr.family = c.AF.UNIX;
    // Leave room for the terminating zero.
    const slice = path.toSlice(addr.path[0 .. addr.path.len - 1]) catch return error.PathTooLong;
    if (slice.len == 0) return error.PathEmpty;
    return addr;
}
