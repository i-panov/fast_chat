const { withAndroidManifest, AndroidConfig } = require("expo/config-plugins");

/**
 * Config plugin that declares the POST_NOTIFICATIONS permission needed for
 * Android 13+ local/system notifications. The expo-notifications plugin
 * already adds its own manifest entries; this keeps the permission explicit
 * for prebuilds that run without regenerating the notifications plugin.
 */
function withAndroidNotifications(config) {
  return withAndroidManifest(config, async (config) => {
    const manifest = config.modResults;
    // Dedupe against the manifest itself so the unifiedpush plugin, the
    // module manifest, and app.json permissions cannot stack duplicates.
    const existing = AndroidConfig.Permissions.getPermissions(manifest);
    if (!existing.includes("android.permission.POST_NOTIFICATIONS")) {
      AndroidConfig.Permissions.addPermission(
        manifest,
        "android.permission.POST_NOTIFICATIONS",
      );
    }
    return config;
  });
}

module.exports = withAndroidNotifications;
