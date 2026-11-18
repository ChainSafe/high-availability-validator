//! The CBOR subset the Nitro Secure Module protocol needs: definite-length maps, text
//! strings, byte strings and null (RFC 8949).

const std = @import("std");

pub const Major = enum(u3) {
    unsigned = 0,
    negative = 1,
    bytes = 2,
    text = 3,
    array = 4,
    map = 5,
    tag = 6,
    simple = 7,
};

const null_byte: u8 = 0xf6;

pub const Writer = struct {
    buf: []u8,
    len: usize = 0,

    pub const Error = error{NoSpaceLeft};

    pub fn written(self: *const Writer) []u8 {
        return self.buf[0..self.len];
    }

    pub fn map(self: *Writer, entries: u64) Error!void {
        try self.header(.map, entries);
    }

    pub fn text(self: *Writer, value: []const u8) Error!void {
        try self.header(.text, value.len);
        try self.append(value);
    }

    pub fn bytes(self: *Writer, value: []const u8) Error!void {
        try self.header(.bytes, value.len);
        try self.append(value);
    }

    pub fn @"null"(self: *Writer) Error!void {
        try self.append(&.{null_byte});
    }

    /// Shortest-form head, as RFC 8949 section 4.2.1 requires of deterministic encoders.
    fn header(self: *Writer, major: Major, value: u64) Error!void {
        const top: u8 = @as(u8, @intFromEnum(major)) << 5;
        var scratch: [9]u8 = undefined;
        const head: []const u8 = if (value < 24) blk: {
            scratch[0] = top | @as(u8, @intCast(value));
            break :blk scratch[0..1];
        } else if (value <= std.math.maxInt(u8)) blk: {
            scratch[0] = top | 24;
            scratch[1] = @intCast(value);
            break :blk scratch[0..2];
        } else if (value <= std.math.maxInt(u16)) blk: {
            scratch[0] = top | 25;
            std.mem.writeInt(u16, scratch[1..3], @intCast(value), .big);
            break :blk scratch[0..3];
        } else if (value <= std.math.maxInt(u32)) blk: {
            scratch[0] = top | 26;
            std.mem.writeInt(u32, scratch[1..5], @intCast(value), .big);
            break :blk scratch[0..5];
        } else blk: {
            scratch[0] = top | 27;
            std.mem.writeInt(u64, scratch[1..9], value, .big);
            break :blk scratch[0..9];
        };
        try self.append(head);
    }

    fn append(self: *Writer, value: []const u8) Error!void {
        if (value.len > self.buf.len - self.len) return error.NoSpaceLeft;
        @memcpy(self.buf[self.len..][0..value.len], value);
        self.len += value.len;
    }
};

pub const Reader = struct {
    buf: []const u8,
    pos: usize = 0,

    pub const Error = error{Malformed};

    pub fn atEnd(self: *const Reader) bool {
        return self.pos == self.buf.len;
    }

    /// Number of entries of a definite-length map.
    pub fn map(self: *Reader) Error!u64 {
        return self.header(.map);
    }

    pub fn text(self: *Reader) Error![]const u8 {
        return self.take(try self.header(.text));
    }

    pub fn bytes(self: *Reader) Error![]const u8 {
        return self.take(try self.header(.bytes));
    }

    /// Argument of the next head, which must have major type `expected`.
    /// Indefinite lengths and reserved encodings are rejected.
    fn header(self: *Reader, expected: Major) Error!u64 {
        const first = (try self.take(1))[0];
        if (first >> 5 != @intFromEnum(expected)) return error.Malformed;
        const info: u5 = @truncate(first);
        return switch (info) {
            0...23 => info,
            24 => (try self.take(1))[0],
            25 => std.mem.readInt(u16, (try self.take(2))[0..2], .big),
            26 => std.mem.readInt(u32, (try self.take(4))[0..4], .big),
            27 => std.mem.readInt(u64, (try self.take(8))[0..8], .big),
            28...31 => error.Malformed,
        };
    }

    fn take(self: *Reader, len: u64) Error![]const u8 {
        if (len > self.buf.len - self.pos) return error.Malformed;
        const n: usize = @intCast(len);
        defer self.pos += n;
        return self.buf[self.pos..][0..n];
    }
};

test {
    _ = @import("cbor_test.zig");
}
