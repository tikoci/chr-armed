/**
 * Inject extra-nic.npk into a RouterOS ARM64 raw disk image.
 *
 * WHY THIS EXISTS:
 *   ARM64 CHR base package ships only virtio_net + SoC-specific drivers.
 *   The ENA (Elastic Network Adapter) driver used by AWS EC2 Graviton instances
 *   lives in the separate `extra-nic.npk` package — ARM64 only, not x86.
 *
 *   Without ENA, CHR on AWS Graviton has PCI-enumerated hardware but zero
 *   Ethernet interfaces (the kernel module simply isn't loaded).
 *
 *   No network → can't SCP the package in → catch-22.
 *
 *   Solution: inject extra-nic.npk into the ext4 rootfs partition of the
 *   raw disk image at build time. RouterOS auto-installs any .npk it finds
 *   in the root filesystem (/) on the next boot.
 *
 * HOW IT WORKS (Linux):
 *   1. sudo modprobe nbd max_part=8
 *   2. sudo qemu-nbd --format=raw --connect=/dev/nbd0 <raw-img>
 *   3. sudo mount /dev/nbd0p2 <tmpdir>        (partition 2 = ext4 rootfs)
 *   4. sudo cp extra-nic.npk <tmpdir>/
 *   5. sudo umount / disconnect
 *
 * macOS: qemu-nbd is available but /dev/nbd* devices don't exist.
 *   The function prints a warning and exits cleanly — the image will lack ENA.
 *   Build in CI (Linux) for a production AWS image.
 *
 * x86_64 images: extra-nic drivers are bundled in the base routeros.npk.
 *   This function is a no-op for x86.
 */

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, basename } from "node:path";
import type { Arch } from "./versions.ts";

/** Download URL for extra-nic.npk for a given RouterOS version. */
export function extraNicUrl(version: string): string {
	return `https://download.mikrotik.com/routeros/${version}/extra-nic-${version}-arm64.npk`;
}

/** Local cache path for extra-nic.npk. */
export function extraNicCachePath(version: string, cacheDir: string): string {
	return join(cacheDir, `extra-nic-${version}-arm64.npk`);
}

/** Download extra-nic.npk (ARM64 only) and cache it. Returns local path. */
export async function downloadExtraNic(version: string, cacheDir: string): Promise<string> {
	mkdirSync(cacheDir, { recursive: true });

	const dest = extraNicCachePath(version, cacheDir);
	if (existsSync(dest)) {
		console.log(`Using cached extra-nic: ${dest}`);
		return dest;
	}

	const url = extraNicUrl(version);
	console.log(`Downloading extra-nic: ${url}`);
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(
			`extra-nic download failed: ${response.status} ${response.statusText}\n  URL: ${url}`,
		);
	}

	const buf = await response.arrayBuffer();
	await Bun.write(dest, buf);
	console.log(`Saved: ${dest} (${(buf.byteLength / 1024 / 1024).toFixed(1)} MB)`);
	return dest;
}

/** Run a command and throw on non-zero exit. */
async function runCmd(argv: string[]): Promise<void> {
	const proc = Bun.spawn(argv, {
		stdout: "inherit",
		stderr: "inherit",
	});
	const code = await proc.exited;
	if (code !== 0) {
		throw new Error(`Command failed (exit ${code}): ${argv.join(" ")}`);
	}
}

/**
 * Inject extra-nic.npk into the ext4 rootfs partition of a RouterOS ARM64
 * raw disk image in-place, using qemu-nbd + loop mount (Linux only).
 *
 * @param rawImgPath  Path to the raw .img file (modified in-place)
 * @param npkPath     Path to the extra-nic.npk to inject
 */
export async function injectExtraNicIntoImage(rawImgPath: string, npkPath: string): Promise<void> {
	if (process.platform !== "linux") {
		console.warn("");
		console.warn("  ⚠  extra-nic injection requires Linux (qemu-nbd + mount).");
		console.warn(`  Platform detected: ${process.platform}`);
		console.warn("  The raw image will NOT have ENA support → no network on AWS EC2 ARM64.");
		console.warn("  Options:");
		console.warn("    • Run this build step on Linux or in GitHub Actions CI");
		console.warn("    • Run in Docker: docker run --privileged -v $PWD:/work ubuntu ...");
		console.warn("    • Manually inject: mount the ext4 partition, cp extra-nic.npk /");
		console.warn("");
		return;
	}

	const mnt = `/tmp/chr-rootfs-inject-${Date.now()}`;

	console.log(`Injecting ${basename(npkPath)} into ${rawImgPath}...`);

	// 1. Load NBD kernel module
	console.log("  Loading NBD kernel module...");
	await runCmd(["sudo", "modprobe", "nbd", "max_part=8"]);

	// 2. Connect raw image to /dev/nbd0
	console.log("  Connecting image to /dev/nbd0 via qemu-nbd...");
	await runCmd(["sudo", "qemu-nbd", "--format=raw", "--connect=/dev/nbd0", rawImgPath]);

	// Short wait for partition devices to be created by the kernel
	await Bun.sleep(1000);

	try {
		// 3. Mount partition 2 (ext4 rootfs — partition 1 is FAT16 EFI)
		mkdirSync(mnt, { recursive: true });
		console.log(`  Mounting /dev/nbd0p2 at ${mnt}...`);
		await runCmd(["sudo", "mount", "/dev/nbd0p2", mnt]);

		try {
			// 4. Check if already injected (idempotent)
			const destFile = join(mnt, basename(npkPath));
			if (existsSync(destFile)) {
				console.log(`  Already present: ${basename(npkPath)} — skipping copy`);
			} else {
				// 5. Copy NPK to rootfs root — RouterOS installs it on next boot
				await runCmd(["sudo", "cp", npkPath, `${mnt}/`]);
				console.log(`✓ Injected ${basename(npkPath)} into image rootfs`);
			}
		} finally {
			// 6. Unmount cleanly before disconnecting NBD
			await runCmd(["sudo", "umount", mnt]);
			rmSync(mnt, { recursive: true, force: true });
		}
	} finally {
		// 7. Disconnect NBD device
		await runCmd(["sudo", "qemu-nbd", "--disconnect", "/dev/nbd0"]);
	}
}

/**
 * Full extra-nic injection pipeline: download + inject.
 *
 * Skips on x86 (drivers are in base package).
 * Warns and exits cleanly on non-Linux platforms.
 */
export async function prepareExtraNic(
	rawImgPath: string,
	version: string,
	cacheDir: string,
	arch: Arch,
): Promise<void> {
	if (arch !== "arm64") {
		// x86_64: extra-nic drivers are bundled inside routeros.npk — nothing to do
		return;
	}

	const npkPath = await downloadExtraNic(version, cacheDir);
	await injectExtraNicIntoImage(rawImgPath, npkPath);
}
