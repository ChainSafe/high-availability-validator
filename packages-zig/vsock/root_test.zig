const std = @import("std");
const c = std.c;
const vsock = @import("root.zig");
const sys = vsock.sys;
const util = @import("test_util.zig");

// Bridge and listener threads free their state after the test body returns, so the
// leak-checking allocator cannot be used.
const allocator = std.heap.c_allocator;

fn plainListener(address: *const util.Address) !sys.fd_t {
    const fd = try sys.socket(c.AF.UNIX);
    errdefer sys.close(fd);
    try sys.bind(fd, address.ptr(), util.Address.len);
    try sys.listen(fd, 8);
    return fd;
}

fn plainConnect(address: *const util.Address) !sys.fd_t {
    const fd = try sys.socket(c.AF.UNIX);
    errdefer sys.close(fd);
    try sys.connect(fd, address.ptr(), util.Address.len);
    return fd;
}

fn readOffer(control: sys.fd_t) !sys.fd_t {
    var message: [vsock.control_message_size]u8 = undefined;
    try util.readExact(control, &message);
    return @intCast(std.mem.readInt(u32, &message, .little));
}

fn readControl(control: sys.fd_t) !sys.fd_t {
    const local = try sys.duplicate(try readOffer(control));
    errdefer sys.close(local);
    try sys.writeAll(control, &.{1});
    return local;
}

test "connectAddress bridges to the remote listener" {
    const address = util.Address.init();
    defer address.deinit();
    const listener = try plainListener(&address);
    defer sys.close(listener);

    const local = try vsock.connectAddress(allocator, c.AF.UNIX, address.ptr(), util.Address.len);
    defer sys.close(local);
    const remote = try sys.accept(listener);
    defer sys.close(remote);

    try sys.writeAll(local, "ping");
    var buf: [4]u8 = undefined;
    try util.readExact(remote, &buf);
    try std.testing.expectEqualStrings("ping", &buf);

    try sys.writeAll(remote, "pong");
    try util.readExact(local, &buf);
    try std.testing.expectEqualStrings("pong", &buf);
}

test "connectAddress reports a refused connection" {
    const address = util.Address.init();
    defer address.deinit();
    try std.testing.expectError(
        error.ConnectionRefused,
        vsock.connectAddress(allocator, c.AF.UNIX, address.ptr(), util.Address.len),
    );
}

test "listenAddress delivers each accepted connection on the control socket" {
    const address = util.Address.init();
    defer address.deinit();
    const control = try vsock.listenAddress(allocator, c.AF.UNIX, address.ptr(), util.Address.len);
    defer sys.close(control);

    var buf: [1]u8 = undefined;
    for ([_]u8{ 'a', 'b', 'c' }) |byte| {
        const remote = try plainConnect(&address);
        defer sys.close(remote);
        const local = try readControl(control);
        defer sys.close(local);

        try sys.writeAll(remote, &.{byte});
        try util.readExact(local, &buf);
        try std.testing.expectEqual(byte, buf[0]);

        try sys.writeAll(local, &.{byte + 1});
        try util.readExact(remote, &buf);
        try std.testing.expectEqual(byte + 1, buf[0]);
    }
}

test "listenAddress reports an address in use" {
    const address = util.Address.init();
    defer address.deinit();
    const listener = try plainListener(&address);
    defer sys.close(listener);
    try std.testing.expectError(
        error.AddressInUse,
        vsock.listenAddress(allocator, c.AF.UNIX, address.ptr(), util.Address.len),
    );
}

test "closing the control socket stops the listener" {
    const address = util.Address.init();
    defer address.deinit();
    const control = try vsock.listenAddress(allocator, c.AF.UNIX, address.ptr(), util.Address.len);
    sys.close(control);

    // The accept thread notices asynchronously; bound the wait.
    var attempts: u32 = 0;
    while (attempts < 200) : (attempts += 1) {
        const fd = plainConnect(&address) catch |err| {
            try std.testing.expectEqual(error.ConnectionRefused, err);
            return;
        };
        sys.close(fd);
        sys.sleepMs(10);
    }
    return error.ListenerStillAccepting;
}

test "closing the control socket reclaims an unclaimed connection" {
    const address = util.Address.init();
    defer address.deinit();
    const control = try vsock.listenAddress(allocator, c.AF.UNIX, address.ptr(), util.Address.len);
    const remote = try plainConnect(&address);
    defer sys.close(remote);
    // Read the offer without adopting it, as when Node closes with buffered data.
    const offered = try readOffer(control);
    sys.close(control);

    for (0..200) |_| {
        const rc = c.fcntl(offered, c.F.GETFD);
        if (rc < 0) {
            try std.testing.expectEqual(c.E.BADF, c.errno(rc));
            return;
        }
        sys.sleepMs(10);
    }
    return error.UnclaimedDescriptorLeaked;
}
