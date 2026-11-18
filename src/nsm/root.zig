//! Attestation documents from the AWS Nitro Secure Module (`/dev/nsm`).
//!
//! Protocol: one `ioctl` carrying a CBOR request and returning a CBOR response.
//! Sources:
//! - https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/nsm.h
//! - https://github.com/aws/aws-nitro-enclaves-nsm-api/blob/5378eca8694deecba7d98ac773cc6acc2bc44ddf/src/api/mod.rs

const std = @import("std");
const builtin = @import("builtin");
const c = std.c;
const cbor = @import("cbor.zig");

pub const request_max_size = 0x1000;
pub const response_max_size = 0x3000;

/// False where there is no NSM device driver.
pub const supported = builtin.os.tag == .linux;

/// Optional fields the module copies into the signed attestation document.
pub const AttestationParams = struct {
    user_data: ?[]const u8 = null,
    nonce: ?[]const u8 = null,
    public_key: ?[]const u8 = null,
};

pub const EncodeError = error{InputTooLarge};

/// Error codes the module returns in place of a result (`ErrorCode` in the NSM API).
pub const ModuleError = error{
    NsmInvalidArgument,
    NsmInvalidIndex,
    NsmInvalidResponse,
    NsmReadOnlyIndex,
    NsmInvalidOperation,
    NsmBufferTooSmall,
    NsmInputTooLarge,
    NsmInternalError,
};

pub const DecodeError = ModuleError || error{
    /// Not the CBOR this module accepts for an attestation response.
    MalformedResponse,
};

pub const DeviceError = error{
    Unsupported,
    DeviceNotFound,
    PermissionDenied,
    InputTooLarge,
    DeviceFailed,
};

/// Encodes `{"Attestation": {"user_data", "nonce", "public_key"}}` into `buf`.
pub fn encodeAttestationRequest(buf: *[request_max_size]u8, params: AttestationParams) EncodeError![]u8 {
    var w: cbor.Writer = .{ .buf = buf };
    encode(&w, params) catch return error.InputTooLarge;
    return w.written();
}

fn encode(w: *cbor.Writer, params: AttestationParams) cbor.Writer.Error!void {
    try w.map(1);
    try w.text("Attestation");
    try w.map(3);
    inline for (.{ "user_data", "nonce", "public_key" }) |field| {
        try w.text(field);
        if (@field(params, field)) |value| try w.bytes(value) else try w.null();
    }
}

/// Returns the attestation document (a COSE_Sign1 structure) inside `response`.
///
/// Accepts exactly `{"Attestation": {"document": bytes}}` or `{"Error": text}`.
/// Anything else, including trailing bytes, is `MalformedResponse`.
pub fn decodeAttestationResponse(response: []const u8) DecodeError![]const u8 {
    var r: cbor.Reader = .{ .buf = response };
    return decode(&r) catch |err| switch (err) {
        error.Malformed => error.MalformedResponse,
        else => |e| e,
    };
}

fn decode(r: *cbor.Reader) (cbor.Reader.Error || ModuleError)![]const u8 {
    if (try r.map() != 1) return error.Malformed;
    const variant = try r.text();

    if (std.mem.eql(u8, variant, "Error")) {
        const code = try r.text();
        if (!r.atEnd()) return error.Malformed;
        return moduleError(code);
    }
    if (!std.mem.eql(u8, variant, "Attestation")) return error.Malformed;

    if (try r.map() != 1) return error.Malformed;
    if (!std.mem.eql(u8, try r.text(), "document")) return error.Malformed;
    const document = try r.bytes();
    if (!r.atEnd() or document.len == 0) return error.Malformed;
    return document;
}

fn moduleError(code: []const u8) (cbor.Reader.Error || ModuleError) {
    const table = .{
        .{ "InvalidArgument", error.NsmInvalidArgument },
        .{ "InvalidIndex", error.NsmInvalidIndex },
        .{ "InvalidResponse", error.NsmInvalidResponse },
        .{ "ReadOnlyIndex", error.NsmReadOnlyIndex },
        .{ "InvalidOperation", error.NsmInvalidOperation },
        .{ "BufferTooSmall", error.NsmBufferTooSmall },
        .{ "InputTooLarge", error.NsmInputTooLarge },
        .{ "InternalError", error.NsmInternalError },
    };
    inline for (table) |entry| {
        if (std.mem.eql(u8, code, entry[0])) return entry[1];
    }
    // Includes "Success", which is not a valid answer to an attestation request.
    return error.Malformed;
}

/// `struct nsm_raw`: request and response buffers as address and length.
const RawMessage = extern struct {
    request_addr: u64,
    request_len: u64,
    response_addr: u64,
    response_len: u64,
};

comptime {
    std.debug.assert(@sizeOf(RawMessage) == 32);
}

/// The NSM character device.
pub const Device = struct {
    fd: c.fd_t,

    const path = "/dev/nsm";
    const magic = 0x0A;

    pub fn open() DeviceError!Device {
        if (!supported) return error.Unsupported;
        const fd = c.open(path, .{ .ACCMODE = .RDWR, .CLOEXEC = true });
        if (fd < 0) return switch (c.errno(fd)) {
            .NOENT, .NODEV, .NXIO => error.DeviceNotFound,
            .ACCES, .PERM => error.PermissionDenied,
            else => error.DeviceFailed,
        };
        return .{ .fd = fd };
    }

    pub fn close(self: Device) void {
        _ = c.close(self.fd);
    }

    /// Sends `request` and returns the response bytes written into `response`.
    pub fn exchange(self: Device, request: []const u8, response: *[response_max_size]u8) DeviceError![]u8 {
        if (!supported) return error.Unsupported;
        std.debug.assert(request.len <= request_max_size);

        var message: RawMessage = .{
            .request_addr = @intFromPtr(request.ptr),
            .request_len = request.len,
            .response_addr = @intFromPtr(response),
            .response_len = response.len,
        };
        const op: u32 = std.os.linux.IOCTL.IOWR(magic, 0, RawMessage);
        while (true) {
            const rc = c.ioctl(self.fd, @bitCast(op), &message);
            if (rc == 0) break;
            switch (c.errno(rc)) {
                .INTR => continue,
                .MSGSIZE => return error.InputTooLarge,
                .ACCES, .PERM => return error.PermissionDenied,
                else => return error.DeviceFailed,
            }
        }
        // The driver never reports more than the buffer it was given.
        if (message.response_len > response.len) return error.DeviceFailed;
        return response[0..@intCast(message.response_len)];
    }
};

pub const AttestError = EncodeError || DecodeError || DeviceError;

/// Requests an attestation document from `device`, any type with `Device.exchange`'s
/// signature. The result points into `response`.
pub fn attest(
    device: anytype,
    params: AttestationParams,
    response: *[response_max_size]u8,
) AttestError![]const u8 {
    var request_buf: [request_max_size]u8 = undefined;
    const request = try encodeAttestationRequest(&request_buf, params);
    return decodeAttestationResponse(try device.exchange(request, response));
}

test {
    _ = @import("cbor.zig");
    _ = @import("root_test.zig");
}
