//! Load only one addon version per process; class instances cannot cross versions.

const js = @import("zapi:zapi").js;
pub const vsock = @import("./vsock.zig");
pub const nsm = @import("./nsm.zig");

comptime {
    js.exportModule(@This(), .{
        .identity = @import("zapi_addon_identity"),
    });
}
