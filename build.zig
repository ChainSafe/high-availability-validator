const std = @import("std");
const zapi = @import("zapi");
const zbuild = @import("zbuild");

pub fn build(b: *std.Build) !void {
    const manifest = @import("build.zig.zon");
    const result = try zbuild.configureBuild(b, manifest, .{});
    const addon = result.library("bindings").?;
    if (addon.root_module.resolved_target.?.result.os.tag != .linux) {
        std.log.err("native-nitro requires a Linux target; build on Linux or pass -Dtarget=<arch>-linux-<abi>", .{});
        return error.UnsupportedPlatform;
    }

    zapi.addAddonIdentity(
        b,
        addon,
        manifest,
    );
}
