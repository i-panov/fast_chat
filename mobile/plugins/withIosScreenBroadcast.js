const fs = require("fs");
const path = require("path");
const {
	withEntitlementsPlist,
	withInfoPlist,
	withXcodeProject,
} = require("expo/config-plugins");

const EXTENSION_NAME = "FastChatBroadcast";
const SWIFT_DIR = path.join(__dirname, "ios-screen-broadcast");
const SWIFT_FILES = [
	"Atomic.swift",
	"SocketConnection.swift",
	"SampleUploader.swift",
	"SampleHandler.swift",
];

function extensionInfoPlist() {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDevelopmentRegion</key>
	<string>$(DEVELOPMENT_LANGUAGE)</string>
	<key>CFBundleDisplayName</key>
	<string>Fast Chat Broadcast</string>
	<key>CFBundleExecutable</key>
	<string>$(EXECUTABLE_NAME)</string>
	<key>CFBundleIdentifier</key>
	<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundleName</key>
	<string>$(PRODUCT_NAME)</string>
	<key>CFBundlePackageType</key>
	<string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
	<key>CFBundleShortVersionString</key>
	<string>1.0</string>
	<key>CFBundleVersion</key>
	<string>1</string>
	<key>NSExtension</key>
	<dict>
		<key>NSExtensionPointIdentifier</key>
		<string>com.apple.broadcast-services-upload</string>
		<key>NSExtensionPrincipalClass</key>
		<string>$(PRODUCT_MODULE_NAME).SampleHandler</string>
		<key>RPBroadcastProcessMode</key>
		<string>RPBroadcastProcessModeSampleBuffer</string>
	</dict>
</dict>
</plist>
`;
}

function extensionEntitlements(appGroup) {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>com.apple.security.application-groups</key>
	<array>
		<string>${appGroup}</string>
	</array>
</dict>
</plist>
`;
}

function buildConfigurations(project, targetUuid) {
	const nativeTarget = project.pbxNativeTargetSection()[targetUuid];
	if (!nativeTarget?.buildConfigurationList) return [];
	const list = project.pbxXCConfigurationList()[nativeTarget.buildConfigurationList];
	if (!list) return [];
	const configs = project.pbxXCBuildConfigurationSection();
	return (list.buildConfigurations ?? [])
		.map((entry) => configs[entry.value])
		.filter(Boolean);
}

function writeExtensionSources(projectRoot, appGroup) {
	const targetDir = path.join(projectRoot, EXTENSION_NAME);
	fs.mkdirSync(targetDir, { recursive: true });
	for (const file of SWIFT_FILES) {
		let contents = fs.readFileSync(path.join(SWIFT_DIR, file), "utf8");
		if (file === "SampleHandler.swift") {
			contents = contents.replace("__APP_GROUP_IDENTIFIER__", appGroup);
		}
		fs.writeFileSync(path.join(targetDir, file), contents);
	}
	fs.writeFileSync(
		path.join(targetDir, `${EXTENSION_NAME}-Info.plist`),
		extensionInfoPlist(),
	);
	fs.writeFileSync(
		path.join(targetDir, `${EXTENSION_NAME}.entitlements`),
		extensionEntitlements(appGroup),
	);
}

function ensureExtensionGroup(project) {
	const { firstProject } = project.getFirstProject();
	const mainGroup = project.getPBXGroupByKey(firstProject.mainGroup);
	const existing = mainGroup.children.find(
		(child) => child.comment === EXTENSION_NAME,
	);
	if (existing) return existing.value;
	const groupKey = project.pbxCreateGroup(EXTENSION_NAME, EXTENSION_NAME);
	mainGroup.children.push({ value: groupKey, comment: EXTENSION_NAME });
	return groupKey;
}

function ensureProjectFile(project, groupKey, basename) {
	const group = project.getPBXGroupByKey(groupKey);
	if (group.children.some((child) => child.comment === basename)) return;
	project.addFile(basename, groupKey);
}

function findExtensionTargetKey(project, name) {
	const section = project.pbxNativeTargetSection();
	for (const [key, target] of Object.entries(section)) {
		if (key.endsWith("_comment") || !target || typeof target !== "object") {
			continue;
		}
		const targetName = String(target.name ?? "").replace(/^"|"$/g, "");
		if (targetName === name) return key;
	}
	return null;
}

function configureExtensionTarget(project, targetUuid, extensionBundleId) {
	const appTarget = project.getFirstTarget();
	const appConfigs = buildConfigurations(project, appTarget.uuid);
	const appSettings = appConfigs[0]?.buildSettings ?? {};
	const configs = buildConfigurations(project, targetUuid);
	const copiedSettings = [
		"DEVELOPMENT_TEAM",
		"CODE_SIGN_STYLE",
		"IPHONEOS_DEPLOYMENT_TARGET",
		"SWIFT_VERSION",
		"TARGETED_DEVICE_FAMILY",
	].filter((key) => appSettings[key] !== undefined);

	for (const config of configs) {
		config.buildSettings = {
			...config.buildSettings,
			PRODUCT_BUNDLE_IDENTIFIER: `"${extensionBundleId}"`,
			INFOPLIST_FILE: `"${EXTENSION_NAME}/${EXTENSION_NAME}-Info.plist"`,
			CODE_SIGN_ENTITLEMENTS: `"${EXTENSION_NAME}/${EXTENSION_NAME}.entitlements"`,
			APPLICATION_EXTENSION_API_ONLY: "YES",
			SKIP_INSTALL: "YES",
		};
		for (const key of copiedSettings) {
			config.buildSettings[key] = appSettings[key];
		}
		if (config.buildSettings.SWIFT_VERSION === undefined) {
			config.buildSettings.SWIFT_VERSION = '"5.0"';
		}
	}
	for (const key of copiedSettings) {
		project.updateBuildProperty(key, appSettings[key], undefined, EXTENSION_NAME);
	}
}

function withIosScreenBroadcast(config, options = {}) {
	const bundleIdentifier =
		options.bundleIdentifier ?? config.ios?.bundleIdentifier ?? "com.fastchat.mobile";
	const appGroup = options.appGroup ?? `group.${bundleIdentifier}`;
	const extensionBundleId =
		options.extensionBundleId ?? `${bundleIdentifier}.broadcast`;

	config = withInfoPlist(config, (mod) => {
		const plist = mod.modResults;
		plist.RTCAppGroupIdentifier = appGroup;
		plist.RTCScreenSharingExtension = extensionBundleId;
		const backgroundModes = Array.isArray(plist.UIBackgroundModes)
			? plist.UIBackgroundModes
			: [];
		if (!backgroundModes.includes("audio")) {
			backgroundModes.push("audio");
		}
		plist.UIBackgroundModes = backgroundModes;
		return mod;
	});

	config = withEntitlementsPlist(config, (mod) => {
		const entitlements = mod.modResults;
		const key = "com.apple.security.application-groups";
		const groups = Array.isArray(entitlements[key]) ? entitlements[key] : [];
		if (!groups.includes(appGroup)) groups.push(appGroup);
		entitlements[key] = groups;
		return mod;
	});

	config = withXcodeProject(config, (mod) => {
		const project = mod.modResults;
		const projectRoot = mod.modRequest.platformProjectRoot;
		writeExtensionSources(projectRoot, appGroup);

		let targetUuid = findExtensionTargetKey(project, EXTENSION_NAME);
		if (!targetUuid) {
			const target = project.addTarget(
				EXTENSION_NAME,
				"app_extension",
				EXTENSION_NAME,
				extensionBundleId,
			);
			targetUuid = target.uuid;
		}
		// addTarget creates only the target and the embed phase. The xcode
		// helper's pbxSourcesBuildPhaseObj falls back to the first matching
		// phase when a target has none, so check the target's own buildPhases
		// before attaching Swift files; otherwise they land in the app target.
		const nativeTarget = project.pbxNativeTargetSection()[targetUuid];
		const hasSourcesPhase = (nativeTarget.buildPhases ?? []).some(
			(phase) => phase.comment === "Sources",
		);
		if (!hasSourcesPhase) {
			project.addBuildPhase([], "PBXSourcesBuildPhase", "Sources", targetUuid);
		}

		const groupKey = ensureExtensionGroup(project);
		const group = project.getPBXGroupByKey(groupKey);
		for (const file of SWIFT_FILES) {
			if (!group.children.some((child) => child.comment === file)) {
				project.addSourceFile(file, { target: targetUuid }, groupKey);
			}
		}
		ensureProjectFile(project, groupKey, `${EXTENSION_NAME}-Info.plist`);
		ensureProjectFile(project, groupKey, `${EXTENSION_NAME}.entitlements`);
		configureExtensionTarget(project, targetUuid, extensionBundleId);
		return mod;
	});

	return config;
}

module.exports = withIosScreenBroadcast;
