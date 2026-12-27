const fs = require("fs");
const path = require("path");
const {
	withAndroidManifest,
	withAppDelegate,
	withDangerousMod,
} = require("expo/config-plugins");

const BACKUP_RULES = `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
    <exclude domain="root" path="." />
    <exclude domain="file" path="." />
    <exclude domain="database" path="." />
    <exclude domain="sharedpref" path="." />
    <exclude domain="external" path="." />
</full-backup-content>
`;

const DATA_EXTRACTION_RULES = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
    <cloud-backup>
        <exclude domain="root" path="." />
        <exclude domain="file" path="." />
        <exclude domain="database" path="." />
        <exclude domain="sharedpref" path="." />
        <exclude domain="external" path="." />
    </cloud-backup>
    <device-transfer>
        <exclude domain="root" path="." />
        <exclude domain="file" path="." />
        <exclude domain="database" path="." />
        <exclude domain="sharedpref" path="." />
        <exclude domain="external" path="." />
    </device-transfer>
</data-extraction-rules>
`;

const IOS_EXCLUSION_SWIFT = `    // Fast Chat: E2EE keys, SQLite history and cached plaintext must not
    // leave the device in iCloud/iTunes backups.
    Self.excludeFastChatDataFromBackup()
    `;

const IOS_HELPER_SWIFT = `
  private static func excludeFastChatDataFromBackup() {
    let fm = FileManager.default
    let dirs = [
      fm.urls(for: .documentDirectory, in: .userDomainMask).first,
      fm.urls(for: .libraryDirectory, in: .userDomainMask).first?.appendingPathComponent("SQLite", isDirectory: true),
      fm.urls(for: .libraryDirectory, in: .userDomainMask).first?.appendingPathComponent("Application Support", isDirectory: true),
    ]
    for url in dirs.compactMap({ $0 }) {
      var target = url
      if !fm.fileExists(atPath: target.path) {
        try? fm.createDirectory(at: target, withIntermediateDirectories: true)
      }
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? target.setResourceValues(values)
    }
  }
`;

function withAndroidBackupPolicy(config) {
	config = withAndroidManifest(config, async (config) => {
		const application = config.modResults.manifest.application?.[0];
		if (!application) return config;
		application.$["android:allowBackup"] = "false";
		application.$["android:fullBackupContent"] =
			"@xml/fastchat_backup_rules";
		application.$["android:dataExtractionRules"] =
			"@xml/fastchat_data_extraction_rules";
		return config;
	});
	return withDangerousMod(config, [
		"android",
		async (config) => {
			const outDir = path.join(
				config.modRequest.platformProjectRoot,
				"app/src/main/res/xml",
			);
			fs.mkdirSync(outDir, { recursive: true });
			fs.writeFileSync(
				path.join(outDir, "fastchat_backup_rules.xml"),
				BACKUP_RULES,
			);
			fs.writeFileSync(
				path.join(outDir, "fastchat_data_extraction_rules.xml"),
				DATA_EXTRACTION_RULES,
			);
			return config;
		},
	]);
}

function withIosBackupExclusion(config) {
	return withAppDelegate(config, async (config) => {
		if (config.modResults.language !== "swift") {
			console.warn(
				"withFastChatBackupPolicy: AppDelegate is not Swift; configure backup exclusion manually",
			);
			return config;
		}
		let contents = config.modResults.contents;
		if (contents.includes("excludeFastChatDataFromBackup")) return config;
		const launchMatch =
			/didFinishLaunchingWithOptions[\s\S]*?\{/.exec(contents);
		if (launchMatch === null) {
			console.warn(
				"withFastChatBackupPolicy: didFinishLaunchingWithOptions not found in AppDelegate",
			);
			return config;
		}
		const insertAt = launchMatch.index + launchMatch[0].length;
		contents =
			contents.slice(0, insertAt) +
			"\n" +
			IOS_EXCLUSION_SWIFT +
			contents.slice(insertAt);
		const classEnd = contents.lastIndexOf("}");
		if (classEnd === -1) return config;
		contents =
			contents.slice(0, classEnd) +
			IOS_HELPER_SWIFT +
			contents.slice(classEnd);
		config.modResults.contents = contents;
		return config;
	});
}

function withFastChatBackupPolicy(config) {
	return withIosBackupExclusion(withAndroidBackupPolicy(config));
}

module.exports = withFastChatBackupPolicy;
