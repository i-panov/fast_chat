const { withAndroidManifest, AndroidConfig } = require("expo/config-plugins");

const SERVICE_NAME = "com.fastchat.unifiedpush.FastChatUnifiedPushService";
const ACTION = "org.unifiedpush.android.connector.PUSH_EVENT";

/**
 * Config plugin that declares the UnifiedPush PushService in the app
 * manifest. The service receives distributor events (new endpoint, new
 * message, registration failures) even when the app process is killed.
 * The module's own AndroidManifest already declares it for library builds;
 * this plugin makes the declaration explicit for prebuilds so a clean
 * `expo prebuild` always produces the service entry.
 */
function withFastChatUnifiedPush(config) {
  return withAndroidManifest(config, async (config) => {
    const manifest = config.modResults;
    const application = manifest.manifest.application?.[0];
    if (!application) return config;

    if (!Array.isArray(application.service)) application.service = [];
    const alreadyDeclared = application.service.some(
      (service) => service.$?.["android:name"] === SERVICE_NAME,
    );
    if (!alreadyDeclared) {
      application.service.push({
        $: {
          "android:name": SERVICE_NAME,
          "android:exported": "false",
        },
        "intent-filter": [
          {
            action: [{ $: { "android:name": ACTION } }],
          },
        ],
      });
    }

    // Dedupe against the manifest itself: app.json permissions and the
    // module manifest may already have added it during prebuild.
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

module.exports = withFastChatUnifiedPush;
