/**
 * Image conversion pipeline: download CHR ARM64 → unzip → convert to qcow2.
 *
 * Requires: qemu-img (from qemu-utils package)
 * On macOS: brew install qemu
 * On Ubuntu: apt install qemu-utils
 */

import { existsSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { type Arch, chrDownloadUrl, chrImageName } from "./versions.ts";
import { prepareExtraNic } from "./inject.ts";

export type OutputFormat = "qcow2" | "raw";

export interface ConvertOptions {
	version: string;
	outputDir: string;
	cacheDir: string;
	arch?: Arch;
	force?: boolean;
	/** Output format: "qcow2" for OCI (default), "raw" for AWS (skips qemu-img). */
	format?: OutputFormat;
	/**
	 * Inject extra-nic.npk into the raw image before upload (ARM64 AWS only).
	 * Required for ENA (Elastic Network Adapter) support on AWS EC2 Graviton.
	 * Linux only — warns and skips on macOS.
	 */
	injectExtraNic?: boolean;
}

export interface ConvertResult {
	/** Path to the qcow2 file (only set when format is "qcow2"). */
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

/** Download CHR image if not cached. */
export async function downloadImage(
	version: string,
	cacheDir: string,
	arch: Arch = "arm64",
): Promise<string> {
	mkdirSync(cacheDir, { recursive: true });

	const url = chrDownloadUrl(version, arch);
	const zipName = `${chrImageName(version, arch)}.img.zip`;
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

	// Stream to disk — Bun.write(path, Response) can hang on large files
	const arrayBuf = await response.arrayBuffer();
	await Bun.write(zipPath, arrayBuf);
	console.log(`Saved: ${zipPath} (${(arrayBuf.byteLength / 1024 / 1024).toFixed(1)} MB)`);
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

	// MikroTik x86 zips contain chr-X.Y.Z.img (no arch suffix) but we
	// name the zip chr-X.Y.Z-x86.img.zip. Rename to our convention.
	if (!existsSync(imgPath)) {
		const { readdirSync, renameSync } = await import("node:fs");
		const extracted = readdirSync(outputDir).find(
			(f) => f.endsWith(".img") && !f.includes("-arm64"),
		);
		if (extracted) {
			const extractedPath = join(outputDir, extracted);
			console.log(`Renaming: ${extracted} → ${imgName}`);
			renameSync(extractedPath, imgPath);
		} else {
			throw new Error(`Expected ${imgPath} after unzip, but not found`);
		}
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

/** Full pipeline: download → unzip → (optionally) convert to qcow2. */
export async function convertImage(opts: ConvertOptions): Promise<ConvertResult> {
	const arch = opts.arch || "arm64";
	const format = opts.format || "qcow2";

	const zipPath = await downloadImage(opts.version, opts.cacheDir, arch);
	const rawPath = await unzipImage(zipPath, opts.outputDir);

	if (opts.injectExtraNic) {
		// AWS ARM64: inject extra-nic.npk before upload so ENA driver is present
		await prepareExtraNic(rawPath, opts.version, opts.cacheDir, arch);
	}

	if (format === "raw") {
		// AWS path: raw image is the final output (no qemu-img needed)
		console.log(`Done (raw format): ${rawPath}`);
		return { qcow2Path: rawPath, rawPath, version: opts.version };
	}

	// OCI path: convert to qcow2
	await checkQemuImg();
	const qcow2Path = await convertToQcow2(rawPath, opts.outputDir);
	return { qcow2Path, rawPath, version: opts.version };
}
