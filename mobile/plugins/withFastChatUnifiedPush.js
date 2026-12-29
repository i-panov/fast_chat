const { withAndroidManifest, AndroidConfig } = require("expo/config-plugins");

const SERVICE_NAME = "com.fastchat.unifiedpush.FastChatUnifiedPushService";
const DOWNLOAD_SERVICE_NAME = "com.fastchat.unifiedpush.FastChatDownloadService";
const ACTION = "org.unifiedpush.android.connector.PUSH_EVENT";
const PERMISSIONS = [
  "android.permission.POST_NOTIFICATIONS",
  "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
  "android.permission.WAKE_LOCK",
];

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

    if (!Array.isArray(application.service)) application.service = [];
    const downloadDeclared = application.service.some(
      (service) => service.$?.["android:name"] === DOWNLOAD_SERVICE_NAME,
    );
    if (!downloadDeclared) {
      application.service.push({
        $: {
          "android:name": DOWNLOAD_SERVICE_NAME,
          "android:exported": "false",
          "android:foregroundServiceType": "dataSync",
        },
      });
    }

    // Dedupe against the manifest itself: app.json permissions and the
    // module manifest may already have added them during prebuild.
    const existing = AndroidConfig.Permissions.getPermissions(manifest);
    for (const permission of PERMISSIONS) {
      if (!existing.includes(permission)) {
        AndroidConfig.Permissions.addPermission(manifest, permission);
        existing.push(permission);
      }
    }
    return config;
  });
}

module.exports = withFastChatUnifiedPush;
