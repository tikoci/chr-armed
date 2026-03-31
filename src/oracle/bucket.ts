/**
 * Oracle Cloud Object Storage operations.
 *
 * Handles bucket creation, object upload, and pre-authenticated request (PAR) creation.
 * Uses OCI REST API directly (no SDK dependency).
 *
 * API Reference: https://docs.oracle.com/en-us/iaas/api/#/en/objectstorage/
 */

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { type OciCredentials, apiHost, signRequest } from "./auth.ts";

const SERVICE = "objectstorage";

/** Get the Object Storage namespace for the tenancy. */
export async function getNamespace(creds: OciCredentials): Promise<string> {
	// Check env override first
	if (process.env.OCI_NAMESPACE) return process.env.OCI_NAMESPACE;

	const host = apiHost(SERVICE, creds.region);
	const path = "/n/";
	const headers = signRequest("GET", path, host, creds);

	const response = await fetch(`https://${host}${path}`, {
		headers: headers as unknown as HeadersInit,
	});
	if (!response.ok) {
		throw new Error(`Failed to get namespace: ${response.status} ${await response.text()}`);
	}

	return (await response.text()).replace(/"/g, "");
}

/** Create a bucket if it doesn't exist. */
export async function ensureBucket(
	creds: OciCredentials,
	namespace: string,
	bucketName: string,
): Promise<void> {
	const host = apiHost(SERVICE, creds.region);

	// Check if bucket exists
	const checkPath = `/n/${namespace}/b/${bucketName}`;
	const checkHeaders = signRequest("GET", checkPath, host, creds);
	const checkResp = await fetch(`https://${host}${checkPath}`, {
		headers: checkHeaders as unknown as HeadersInit,
	});

	if (checkResp.ok) {
		console.log(`Bucket exists: ${bucketName}`);
		return;
	}

	if (checkResp.status !== 404) {
		throw new Error(`Bucket check failed: ${checkResp.status} ${await checkResp.text()}`);
	}

	// Create bucket
	console.log(`Creating bucket: ${bucketName}`);
	const createPath = `/n/${namespace}/b/`;
	const body = JSON.stringify({
		name: bucketName,
		compartmentId: creds.compartmentId,
		publicAccessType: "NoPublicAccess",
	});
	const createHeaders = signRequest("POST", createPath, host, creds, body);
	const createResp = await fetch(`https://${host}${createPath}`, {
		method: "POST",
		headers: createHeaders as unknown as HeadersInit,
		body,
	});

	if (!createResp.ok) {
		throw new Error(`Bucket creation failed: ${createResp.status} ${await createResp.text()}`);
	}

	console.log(`Created bucket: ${bucketName}`);
}

/** Upload a file to Object Storage. */
export async function uploadObject(
	creds: OciCredentials,
	namespace: string,
	bucketName: string,
	filePath: string,
	objectName?: string,
): Promise<string> {
	const name = objectName || basename(filePath);
	const host = apiHost(SERVICE, creds.region);
	const path = `/n/${namespace}/b/${bucketName}/o/${encodeURIComponent(name)}`;

	console.log(`Uploading: ${filePath} → ${bucketName}/${name}`);
	const fileData = readFileSync(filePath);

	// For object upload, we need content-type and content-length
	const hasher = new Bun.CryptoHasher("sha256");
	hasher.update(fileData);
	const sha256 = hasher.digest("base64");

	const headers = signRequest("PUT", path, host, creds, fileData);
	// Override content-type for binary upload
	const fetchHeaders: Record<string, string> = {
		...(headers as unknown as Record<string, string>),
		"content-type": "application/octet-stream",
		"content-length": String(fileData.length),
		"x-content-sha256": sha256,
	};

	const response = await fetch(`https://${host}${path}`, {
		method: "PUT",
		headers: fetchHeaders,
		body: fileData,
	});

	if (!response.ok) {
		throw new Error(`Upload failed: ${response.status} ${await response.text()}`);
	}

	console.log(`Uploaded: ${name} (${(fileData.length / 1024 / 1024).toFixed(1)} MB)`);
	return name;
}

/** Create a pre-authenticated request (PAR) for public read access. */
export async function createPar(
	creds: OciCredentials,
	namespace: string,
	bucketName: string,
	objectName: string,
	expiresInDays = 365,
): Promise<string> {
	const host = apiHost(SERVICE, creds.region);
	const path = `/n/${namespace}/b/${bucketName}/p/`;

	const expiry = new Date();
	expiry.setDate(expiry.getDate() + expiresInDays);

	const body = JSON.stringify({
		name: `par-${objectName}-${Date.now()}`,
		objectName: objectName,
		accessType: "ObjectRead",
		timeExpires: expiry.toISOString(),
	});

	const headers = signRequest("POST", path, host, creds, body);
	const response = await fetch(`https://${host}${path}`, {
		method: "POST",
		headers: headers as unknown as HeadersInit,
		body,
	});

	if (!response.ok) {
		throw new Error(`PAR creation failed: ${response.status} ${await response.text()}`);
	}

	const result = await response.json();
	const parUrl = `https://${host}${(result as { accessUri: string }).accessUri}`;
	console.log(`PAR created: ${parUrl} (expires ${expiry.toISOString()})`);
	return parUrl;
}
