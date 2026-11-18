//! Load only one addon version per process; class instances cannot cross versions.

const js = @import("zapi:zapi").js;

comptime {
    js.exportModule(@This(), .{
        .identity = @import("zapi_addon_identity"),
    });
}
