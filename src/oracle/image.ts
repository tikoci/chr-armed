/**
 * Oracle Cloud Compute — custom image import and configuration.
 *
 * Handles: import qcow2 as custom image, set shape compatibility, set UEFI boot.
 *
 * API Reference: https://docs.oracle.com/en-us/iaas/api/#/en/iaas/
 */

import { type OciCredentials, apiHost, ociRequest } from "./auth.ts";

const SERVICE = "iaas";

export interface ImageImportOptions {
	namespace: string;
	bucketName: string;
	objectName: string;
	displayName: string;
	compartmentId?: string;
}

export interface ImageInfo {
	id: string;
	displayName: string;
	lifecycleState: string;
	sizeInMBs: number;
}

/** Import a QCOW2 image from Object Storage as a custom compute image. */
export async function importImage(
	creds: OciCredentials,
	opts: ImageImportOptions,
): Promise<string> {
	const compartmentId = opts.compartmentId || creds.compartmentId;

	console.log(`Importing image: ${opts.objectName} as "${opts.displayName}"`);

	const body = {
		compartmentId,
		displayName: opts.displayName,
		launchMode: "PARAVIRTUALIZED",
		imageSourceDetails: {
			sourceType: "objectStorageTuple",
			namespaceName: opts.namespace,
			bucketName: opts.bucketName,
			objectName: opts.objectName,
			sourceImageType: "QCOW2",
		},
	};

	const response = await ociRequest("POST", SERVICE, "/20160918/images", creds, body);
	if (!response.ok) {
		throw new Error(`Image import failed: ${response.status} ${await response.text()}`);
	}

	const result = (await response.json()) as ImageInfo;
	console.log(`Image import started: ${result.id} (state: ${result.lifecycleState})`);
	return result.id;
}

/** Wait for an image to reach AVAILABLE state. */
export async function waitForImage(
	creds: OciCredentials,
	imageId: string,
	timeoutMs = 600_000,
	pollIntervalMs = 15_000,
): Promise<ImageInfo> {
	const start = Date.now();

	while (Date.now() - start < timeoutMs) {
		const response = await ociRequest("GET", SERVICE, `/20160918/images/${imageId}`, creds);
		if (!response.ok) {
			throw new Error(`Image status check failed: ${response.status}`);
		}

		const image = (await response.json()) as ImageInfo;
		console.log(`Image ${imageId}: ${image.lifecycleState}`);

		if (image.lifecycleState === "AVAILABLE") return image;
		if (image.lifecycleState === "FAILED") {
			throw new Error(`Image import failed for ${imageId}`);
		}

		await Bun.sleep(pollIntervalMs);
	}

	throw new Error(`Image import timed out after ${timeoutMs / 1000}s`);
}

/**
 * Add image shape compatibility for a compute shape.
 *
 * For flex shapes (e.g. VM.Standard.A1.Flex): provides OCPU/memory constraints.
 * For fixed shapes (e.g. VM.Standard.E2.1.Micro): empty body (no constraints).
 */
export async function setImageShapeCompatibility(
	creds: OciCredentials,
	imageId: string,
	shape = "VM.Standard.A1.Flex",
): Promise<void> {
	console.log(`Setting shape compatibility: ${imageId} → ${shape}`);

	const path = `/20160918/images/${imageId}/shapes/${shape}`;
	// Flex shapes need constraints; fixed shapes must use empty body
	const isFlex = shape.includes(".Flex") || shape.includes(".Generic");
	const body = isFlex
		? { memoryConstraints: { minInGBs: 1, maxInGBs: 24 }, ocpuConstraints: { min: 1, max: 4 } }
		: {};

	const response = await ociRequest("PUT", SERVICE, path, creds, body);
	if (!response.ok) {
		throw new Error(
			`Shape compatibility update failed: ${response.status} ${await response.text()}`,
		);
	}

	console.log(`Shape set to ${shape}`);
}

/**
 * Remove incompatible shapes. List all current shape compatibilities,
 * then remove any that aren't the target ARM64 shape.
 */
export async function removeNonArmShapes(
	creds: OciCredentials,
	imageId: string,
	keepShape = "VM.Standard.A1.Flex",
): Promise<void> {
	const listPath = `/20160918/images/${imageId}/shapes`;
	const response = await ociRequest("GET", SERVICE, listPath, creds);
	if (!response.ok) return; // Non-fatal — shape list may not be populated yet

	const shapes = (await response.json()) as Array<{ shape: string }>;
	for (const s of shapes) {
		if (s.shape !== keepShape) {
			console.log(`Removing shape: ${s.shape}`);
			const delPath = `/20160918/images/${imageId}/shapes/${s.shape}`;
			await ociRequest("DELETE", SERVICE, delPath, creds);
		}
	}
}

/** Delete a custom image. Useful for test cleanup. */
export async function deleteImage(creds: OciCredentials, imageId: string): Promise<void> {
	console.log(`Deleting image: ${imageId}`);
	const response = await ociRequest("DELETE", SERVICE, `/20160918/images/${imageId}`, creds);
	if (!response.ok && response.status !== 404) {
		throw new Error(`Image delete failed: ${response.status}`);
	}
}
