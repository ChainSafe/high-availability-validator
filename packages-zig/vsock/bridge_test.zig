const std = @import("std");
const bridge = @import("bridge.zig");
const sys = @import("sys.zig");
const util = @import("test_util.zig");

const allocator = std.testing.allocator;

/// Two socket pairs joined by a bridge: bytes written to `a` arrive at `b` and back.
const Fixture = struct {
    a: sys.fd_t,
    b: sys.fd_t,

    fn init() !Fixture {
        const left = try sys.socketpair();
        const right = try sys.socketpair();
        // Allocations outlive the test body (freed by the bridge threads), so the
        // leak-checking allocator cannot be used here.
        try bridge.start(std.heap.c_allocator, left[1], right[1]);
        return .{ .a = left[0], .b = right[0] };
    }
};

test "copies bytes in both directions" {
    const f = try Fixture.init();
    defer sys.close(f.a);
    defer sys.close(f.b);

    try sys.writeAll(f.a, "ping");
    var buf: [4]u8 = undefined;
    try util.readExact(f.b, &buf);
    try std.testing.expectEqualStrings("ping", &buf);

    try sys.writeAll(f.b, "pong");
    try util.readExact(f.a, &buf);
    try std.testing.expectEqualStrings("pong", &buf);
}

test "passes a half-close on and keeps the other direction open" {
    const f = try Fixture.init();
    defer sys.close(f.a);
    defer sys.close(f.b);

    sys.shutdown(f.b, .write);
    var buf: [4]u8 = undefined;
    try std.testing.expectEqual(0, try sys.read(f.a, &buf));

    try sys.writeAll(f.a, "late");
    try util.readExact(f.b, &buf);
    try std.testing.expectEqualStrings("late", &buf);
}

test "closing one side ends the other" {
    const f = try Fixture.init();
    defer sys.close(f.b);

    sys.close(f.a);
    var buf: [1]u8 = undefined;
    try std.testing.expectEqual(0, try sys.read(f.b, &buf));
}

test "closing the local socket after a half-close releases an idle bridge" {
    const f = try Fixture.init();
    defer sys.close(f.a);

    sys.shutdown(f.b, .write);
    var buf: [1]u8 = undefined;
    try std.testing.expectEqual(0, try sys.read(f.a, &buf));
    sys.close(f.b);

    for (0..200) |_| {
        if (sys.peerClosed(f.a)) return;
        sys.sleepMs(10);
    }
    return error.BridgeStillOpen;
}

const Writer = struct {
    fn run(fd: sys.fd_t, bytes: []const u8) void {
        sys.writeAll(fd, bytes) catch {};
        sys.shutdown(fd, .write);
    }
};

test "transfers more than the socket buffers hold in both directions at once" {
    const f = try Fixture.init();
    defer sys.close(f.a);
    defer sys.close(f.b);

    const size = 4 * 1024 * 1024;
    const from_a = try allocator.alloc(u8, size);
    defer allocator.free(from_a);
    const from_b = try allocator.alloc(u8, size);
    defer allocator.free(from_b);
    util.fill(from_a, 1);
    util.fill(from_b, 2);

    const write_a = try std.Thread.spawn(.{}, Writer.run, .{ f.a, from_a });
    const write_b = try std.Thread.spawn(.{}, Writer.run, .{ f.b, from_b });

    const got = try allocator.alloc(u8, size);
    defer allocator.free(got);
    const Reader = struct {
        fn run(fd: sys.fd_t, out: []u8, result: *anyerror!void) void {
            result.* = util.readExact(fd, out);
        }
    };
    var read_b_result: anyerror!void = {};
    const read_b = try std.Thread.spawn(.{}, Reader.run, .{ f.b, got, &read_b_result });

    const got_a = try allocator.alloc(u8, size);
    defer allocator.free(got_a);
    try util.readExact(f.a, got_a);

    read_b.join();
    write_a.join();
    write_b.join();
    try read_b_result;
    try std.testing.expectEqualSlices(u8, from_a, got);
    try std.testing.expectEqualSlices(u8, from_b, got_a);
}
