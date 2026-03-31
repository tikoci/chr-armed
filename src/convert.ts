/**
 * Image conversion pipeline: download CHR ARM64 → unzip → convert to qcow2.
 *
 * Requires: qemu-img (from qemu-utils package)
 * On macOS: brew install qemu
 * On Ubuntu: apt install qemu-utils
 */

import { existsSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { chrDownloadUrl, chrImageName } from "./versions.ts";

export interface ConvertOptions {
	version: string;
	outputDir: string;
	cacheDir: string;
	force?: boolean;
}

export interface ConvertResult {
	qcow2Path: string;
	rawPath: string;
	version: string;
}

/** Check that qemu-img is available. */
export async function checkQemuImg(): Promise<void> {
	const proc = Bun.spawn(["qemu-img", "--version"], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const exitCode = await proc.exited;
	if (exitCode !== 0) {
		throw new Error(
			"qemu-img not found. Install with: brew install qemu (macOS) or apt install qemu-utils (Linux)",
		);
	}
}

/** Download CHR ARM64 image if not cached. */
export async function downloadImage(version: string, cacheDir: string): Promise<string> {
	mkdirSync(cacheDir, { recursive: true });

	const url = chrDownloadUrl(version);
	const zipName = `${chrImageName(version)}.img.zip`;
	const zipPath = join(cacheDir, zipName);

	if (existsSync(zipPath)) {
		console.log(`Using cached: ${zipPath}`);
		return zipPath;
	}

	console.log(`Downloading: ${url}`);
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`Download failed: ${response.status} ${response.statusText} for ${url}`);
	}

	await Bun.write(zipPath, response);
	console.log(`Saved: ${zipPath}`);
	return zipPath;
}

/** Unzip the downloaded image. */
export async function unzipImage(zipPath: string, outputDir: string): Promise<string> {
	mkdirSync(outputDir, { recursive: true });

	const imgName = basename(zipPath, ".zip");
	const imgPath = join(outputDir, imgName);

	if (existsSync(imgPath)) {
		console.log(`Already extracted: ${imgPath}`);
		return imgPath;
	}

	console.log(`Extracting: ${zipPath}`);
	const proc = Bun.spawn(["unzip", "-o", zipPath, "-d", outputDir], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const exitCode = await proc.exited;
	if (exitCode !== 0) {
		const stderr = await new Response(proc.stderr).text();
		throw new Error(`unzip failed: ${stderr}`);
	}

	// MikroTik zips contain the .img file directly
	if (!existsSync(imgPath)) {
		throw new Error(`Expected ${imgPath} after unzip, but not found`);
	}

	return imgPath;
}

/** Convert raw image to qcow2. */
export async function convertToQcow2(rawPath: string, outputDir: string): Promise<string> {
	mkdirSync(outputDir, { recursive: true });

	const name = basename(rawPath, ".img");
	const qcow2Path = join(outputDir, `${name}.qcow2`);

	if (existsSync(qcow2Path)) {
		console.log(`Already converted: ${qcow2Path}`);
		return qcow2Path;
	}

	console.log(`Converting: ${rawPath} → ${qcow2Path}`);
	const proc = Bun.spawn(["qemu-img", "convert", "-f", "raw", "-O", "qcow2", rawPath, qcow2Path], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const exitCode = await proc.exited;
	if (exitCode !== 0) {
		const stderr = await new Response(proc.stderr).text();
		throw new Error(`qemu-img convert failed: ${stderr}`);
	}

	console.log(`Created: ${qcow2Path}`);
	return qcow2Path;
}

/** Full pipeline: download → unzip → convert to qcow2. */
export async function convertImage(opts: ConvertOptions): Promise<ConvertResult> {
	await checkQemuImg();

	const zipPath = await downloadImage(opts.version, opts.cacheDir);
	const rawPath = await unzipImage(zipPath, opts.outputDir);
	const qcow2Path = await convertToQcow2(rawPath, opts.outputDir);

	return { qcow2Path, rawPath, version: opts.version };
}
