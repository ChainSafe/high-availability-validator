//! NAPI bindings for the AWS Nitro Secure Module.

const zapi = @import("zapi:zapi");
const js = zapi.js;
const napi = zapi.napi;
const nsm = @import("nsm");

pub const supported: bool = nsm.supported;

const AttestTask = struct {
    /// Encoded on the JS thread: validates the complete size and snapshots the inputs.
    request: []u8,
    response: [nsm.response_max_size]u8 = undefined,
    /// Null until `compute` succeeds; the task is heap-resident, so storing a length
    /// instead of a slice avoids a self-referential pointer.
    document: ?struct { start: usize, len: usize } = null,

    pub fn compute(self: *AttestTask) !void {
        const device = try nsm.Device.open();
        defer device.close();
        const document = try nsm.decodeAttestationResponse(try device.exchange(self.request, &self.response));
        self.document = .{ .start = document.ptr - &self.response, .len = document.len };
    }

    pub fn resolve(self: *AttestTask, env: napi.Env) !napi.Value {
        const document = self.document.?;
        var owned: js.OwnedUint8Array = try .fromSlice(js.allocator(), self.response[document.start..][0..document.len]);
        defer owned.deinit();
        return owned.intoValue(env);
    }

    pub fn deinit(self: *AttestTask) void {
        js.allocator().free(self.request);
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
    var buf: [nsm.request_max_size]u8 = undefined;
    const encoded = try nsm.encodeAttestationRequest(&buf, .{
        .user_data = if (user_data) |array| try array.toSlice() else null,
        .nonce = if (nonce) |array| try array.toSlice() else null,
        .public_key = if (public_key) |array| try array.toSlice() else null,
    });
    const request = try js.allocator().dupe(u8, encoded);
    errdefer js.allocator().free(request);
    return js.spawn(AttestTask, .{ .request = request }, "nsm.attest");
}
