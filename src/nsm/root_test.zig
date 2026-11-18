const std = @import("std");
const nsm = @import("root.zig");

fn unhex(buf: []u8, hex: []const u8) []u8 {
    return std.fmt.hexToBytes(buf, hex) catch unreachable;
}

// Vectors from the NSM API tests, produced there by serde_cbor 0.11.2.
// Source: https://github.com/aws/aws-nitro-enclaves-nsm-api/blob/5378eca8694deecba7d98ac773cc6acc2bc44ddf/src/api/mod.rs#L342-L419
const request_vector = "a16b4174746573746174696f6ea369757365725f64617461420909656e6f6e6365f66a7075626c69635f6b65794107";
const response_vector = "a16b4174746573746174696f6ea168646f63756d656e7442d284";
const error_vector = "a1654572726f726c496e76616c6964496e646578";

test "request encoding matches the NSM API vector" {
    var buf: [nsm.request_max_size]u8 = undefined;
    const request = try nsm.encodeAttestationRequest(&buf, .{
        .user_data = &.{ 9, 9 },
        .nonce = null,
        .public_key = &.{7},
    });
    var want: [64]u8 = undefined;
    try std.testing.expectEqualSlices(u8, unhex(&want, request_vector), request);
}

test "request with no fields encodes three nulls" {
    var buf: [nsm.request_max_size]u8 = undefined;
    const request = try nsm.encodeAttestationRequest(&buf, .{});
    var want: [64]u8 = undefined;
    try std.testing.expectEqualSlices(
        u8,
        unhex(&want, "a16b4174746573746174696f6ea369757365725f64617461f6656e6f6e6365f66a7075626c69635f6b6579f6"),
        request,
    );
}

test "request larger than the device limit is rejected" {
    var buf: [nsm.request_max_size]u8 = undefined;
    const big: [nsm.request_max_size]u8 = @splat(0);
    try std.testing.expectError(error.InputTooLarge, nsm.encodeAttestationRequest(&buf, .{ .user_data = &big }));
}

test "response decoding matches the NSM API vector" {
    var buf: [64]u8 = undefined;
    const document = try nsm.decodeAttestationResponse(unhex(&buf, response_vector));
    try std.testing.expectEqualSlices(u8, &.{ 0xd2, 0x84 }, document);
}

test "response error codes map to module errors" {
    var buf: [64]u8 = undefined;
    try std.testing.expectError(error.NsmInvalidIndex, nsm.decodeAttestationResponse(unhex(&buf, error_vector)));
}

test "malformed responses are rejected" {
    const cases = [_][]const u8{
        "", // empty
        "a16b4174746573746174696f6ea168646f63756d656e7442d28400", // trailing byte
        "a16b4174746573746174696f6ea168646f63756d656e7442d2", // truncated document
        "a16b4174746573746174696f6ea168646f63756d656e7440", // empty document
        "a16b4174746573746174696f6ea168646f63756d656e7462d284", // document is text
        "a16b4174746573746174696f6ea1686e6f63756d656e7442d284", // wrong field name
        "a16b4174746573746174696f6ea0", // no fields
        "a26b4174746573746174696f6ea168646f63756d656e7442d284", // outer map of two
        "a16947657452616e646f6da16672616e646f6d43040404", // GetRandom response
        "674c6f636b504352", // LockPCR response (bare text)
        "a1654572726f726753756363657373", // Error(Success)
        "a1654572726f726542616443646f", // unknown error code
        "bf6b4174746573746174696f6ea168646f63756d656e7442d284ff", // indefinite-length map
    };
    var buf: [64]u8 = undefined;
    for (cases) |case| {
        try std.testing.expectError(error.MalformedResponse, nsm.decodeAttestationResponse(unhex(&buf, case)));
    }
}

const FakeDevice = struct {
    reply: []const u8,
    seen: [nsm.request_max_size]u8 = undefined,
    seen_len: usize = 0,

    pub fn exchange(
        self: *FakeDevice,
        request: []const u8,
        response: *[nsm.response_max_size]u8,
    ) nsm.DeviceError![]u8 {
        @memcpy(self.seen[0..request.len], request);
        self.seen_len = request.len;
        @memcpy(response[0..self.reply.len], self.reply);
        return response[0..self.reply.len];
    }
};

test "attest sends the encoded request and returns the document" {
    var reply_buf: [64]u8 = undefined;
    var device: FakeDevice = .{ .reply = unhex(&reply_buf, response_vector) };
    var response: [nsm.response_max_size]u8 = undefined;

    const document = try nsm.attest(&device, .{ .user_data = &.{ 9, 9 }, .public_key = &.{7} }, &response);

    try std.testing.expectEqualSlices(u8, &.{ 0xd2, 0x84 }, document);
    var want: [64]u8 = undefined;
    try std.testing.expectEqualSlices(u8, unhex(&want, request_vector), device.seen[0..device.seen_len]);
}

test "attest surfaces a module error" {
    var reply_buf: [64]u8 = undefined;
    var device: FakeDevice = .{ .reply = unhex(&reply_buf, error_vector) };
    var response: [nsm.response_max_size]u8 = undefined;
    try std.testing.expectError(error.NsmInvalidIndex, nsm.attest(&device, .{}, &response));
}

test "the device is unsupported off Linux" {
    if (nsm.supported) return error.SkipZigTest;
    try std.testing.expectError(error.Unsupported, nsm.Device.open());
}
