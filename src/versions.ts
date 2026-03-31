/**
 * Resolve RouterOS version numbers from channel names.
 * Channels: stable, long-term, testing, development
 */

export type Channel = "stable" | "long-term" | "testing" | "development";

const UPGRADE_URL = "https://upgrade.mikrotik.com/routeros/NEWESTa7";

export interface VersionInfo {
	channel: Channel;
	version: string;
}

/** Fetch the latest version for a given channel from MikroTik's upgrade server. */
export async function resolveVersion(channel: Channel): Promise<string> {
	const channelParam = channel === "long-term" ? "long-term" : channel;
	const url = `${UPGRADE_URL}.${channelParam}`;

	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`Failed to fetch version for ${channel}: ${response.status}`);
	}

	const text = await response.text();
	// Response format: "7.22.1 1774276515" (version + unix timestamp)
	const version = text.trim().split(/\s+/)[0]?.trim();
	if (!version || !/^\d+\.\d+/.test(version)) {
		throw new Error(`Unexpected version format for ${channel}: ${text}`);
	}

	return version;
}

/** Fetch latest versions for all channels. */
export async function resolveAllVersions(): Promise<VersionInfo[]> {
	const channels: Channel[] = ["stable", "long-term", "testing", "development"];
	const results = await Promise.all(
		channels.map(async (channel) => ({
			channel,
			version: await resolveVersion(channel),
		})),
	);
	return results;
}

export type Arch = "arm64" | "x86";

/** Build the MikroTik download URL for a CHR image. */
export function chrDownloadUrl(version: string, arch: Arch = "arm64"): string {
	const suffix = arch === "arm64" ? "-arm64" : "";
	return `https://download.mikrotik.com/routeros/${version}/chr-${version}${suffix}.img.zip`;
}

/** Build the expected image filename. */
export function chrImageName(version: string, arch: Arch = "arm64"): string {
	return `chr-${version}-${arch}`;
}
