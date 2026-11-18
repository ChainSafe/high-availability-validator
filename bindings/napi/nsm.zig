//! NAPI bindings for the AWS Nitro Secure Module.

const std = @import("std");
const zapi = @import("zapi:zapi");
const js = zapi.js;
const napi = zapi.napi;
const nsm = @import("nsm");

pub const supported: bool = nsm.supported;

const AttestTask = struct {
    /// One allocation holding the copied inputs back to back.
    inputs: []u8,
    user_data: ?[]const u8,
    nonce: ?[]const u8,
    public_key: ?[]const u8,
    response: [nsm.response_max_size]u8 = undefined,
    /// Null until `compute` succeeds; the task is heap-resident, so storing a length
    /// instead of a slice avoids a self-referential pointer.
    document: ?struct { start: usize, len: usize } = null,

    pub fn compute(self: *AttestTask) !void {
        const device = try nsm.Device.open();
        defer device.close();
        const document = try nsm.attest(device, .{
            .user_data = self.user_data,
            .nonce = self.nonce,
            .public_key = self.public_key,
        }, &self.response);
        self.document = .{ .start = document.ptr - &self.response, .len = document.len };
    }

    pub fn resolve(self: *AttestTask, env: napi.Env) !napi.Value {
        const document = self.document.?;
        var owned: js.OwnedUint8Array = try .fromSlice(js.allocator(), self.response[document.start..][0..document.len]);
        defer owned.deinit();
        return owned.intoValue(env);
    }

    pub fn deinit(self: *AttestTask) void {
        js.allocator().free(self.inputs);
    }
};

/// Requests an attestation document on the libuv pool.
///
/// Each argument is copied into the signed document when present. The promise resolves
/// with the document (COSE_Sign1 bytes) and rejects with the name of the failure, such as
/// `DeviceNotFound` or `NsmInvalidArgument`.
///
/// Throws `InputTooLarge` when the arguments cannot fit one request.
pub fn attest(user_data: ?js.Uint8Array, nonce: ?js.Uint8Array, public_key: ?js.Uint8Array) !js.Value {
    const args = [_]?js.Uint8Array{ user_data, nonce, public_key };
    var slices: [args.len]?[]const u8 = undefined;
    var total: usize = 0;
    for (args, &slices) |arg, *slice| {
        slice.* = if (arg) |array| try array.toSlice() else null;
        if (slice.*) |bytes| {
            if (bytes.len > nsm.request_max_size) return error.InputTooLarge;
            total += bytes.len;
        }
    }
    if (total > nsm.request_max_size) return error.InputTooLarge;

    // JS may change or release its buffers before the worker runs: copy them.
    const inputs = try js.allocator().alloc(u8, total);
    errdefer js.allocator().free(inputs);
    var copies: [args.len]?[]const u8 = undefined;
    var offset: usize = 0;
    for (slices, &copies) |slice, *copy| {
        copy.* = if (slice) |bytes| blk: {
            const dest = inputs[offset..][0..bytes.len];
            @memcpy(dest, bytes);
            offset += bytes.len;
            break :blk dest;
        } else null;
    }

    return js.spawn(AttestTask, .{
        .inputs = inputs,
        .user_data = copies[0],
        .nonce = copies[1],
        .public_key = copies[2],
    }, "nsm.attest");
}
