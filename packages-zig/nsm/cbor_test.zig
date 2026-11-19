const std = @import("std");
const cbor = @import("cbor.zig");

fn expectHex(expected: []const u8, actual: []const u8) !void {
    var buf: [64]u8 = undefined;
    const want = try std.fmt.hexToBytes(&buf, expected);
    try std.testing.expectEqualSlices(u8, want, actual);
}

test "writer uses the shortest head for each length" {
    var buf: [70_000]u8 = undefined;
    const zeros: [66_000]u8 = @splat(0);

    for ([_]struct { len: usize, head: []const u8 }{
        .{ .len = 0, .head = "40" },
        .{ .len = 23, .head = "57" },
        .{ .len = 24, .head = "5818" },
        .{ .len = 255, .head = "58ff" },
        .{ .len = 256, .head = "590100" },
        .{ .len = 65_535, .head = "59ffff" },
        .{ .len = 65_536, .head = "5a00010000" },
    }) |case| {
        var w: cbor.Writer = .{ .buf = &buf };
        try w.bytes(zeros[0..case.len]);
        const head_len = case.head.len / 2;
        try expectHex(case.head, w.written()[0..head_len]);
        try std.testing.expectEqual(head_len + case.len, w.written().len);

        var r: cbor.Reader = .{ .buf = w.written() };
        try std.testing.expectEqual(case.len, (try r.bytes()).len);
        try std.testing.expect(r.atEnd());
    }
}

test "writer encodes maps, text and null" {
    var buf: [16]u8 = undefined;
    var w: cbor.Writer = .{ .buf = &buf };
    try w.map(1);
    try w.text("a");
    try w.null();
    try expectHex("a16161f6", w.written());
}

test "writer fails when the buffer is full" {
    var buf: [3]u8 = undefined;
    var w: cbor.Writer = .{ .buf = &buf };
    try std.testing.expectError(error.NoSpaceLeft, w.text("abc"));
}

test "reader rejects wrong types, truncation and indefinite lengths" {
    const cases = [_][]const u8{
        &.{}, // empty
        &.{0x61}, // text of length 1, no content
        &.{ 0x58, 0x02, 0x00 }, // bytes of length 2, one byte present
        &.{0x59}, // truncated head
        &.{0x5f}, // indefinite-length bytes
        &.{0x5c}, // reserved additional information
        &.{0x00}, // unsigned integer, not bytes
    };
    for (cases) |case| {
        var r: cbor.Reader = .{ .buf = case };
        try std.testing.expectError(error.Malformed, r.bytes());
    }
}

test "reader rejects a length larger than the address space allows" {
    var r: cbor.Reader = .{ .buf = &.{ 0x5b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff } };
    try std.testing.expectError(error.Malformed, r.bytes());
}
