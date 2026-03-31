/**
 * OCI request signing for Oracle Cloud Infrastructure REST API.
 *
 * Implements the OCI request signature scheme:
 * https://docs.oracle.com/en-us/iaas/Content/API/Concepts/signingrequests.htm
 *
 * Uses RSA-SHA256 signatures over canonicalized headers.
 * Supports loading credentials from .env or environment variables.
 */

import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface OciCredentials {
	tenancyOcid: string;
	userOcid: string;
	fingerprint: string;
	privateKey: string;
	region: string;
	compartmentId: string;
}

export interface OciSignedHeaders {
	authorization: string;
	date: string;
	"x-date"?: string;
	"content-type"?: string;
	"content-length"?: string;
	"x-content-sha256"?: string;
	host: string;
}

/** Load OCI credentials from environment variables. */
export function loadCredentials(): OciCredentials {
	const required = (key: string): string => {
		const val = process.env[key];
		if (!val) throw new Error(`Missing environment variable: ${key}`);
		return val;
	};

	let privateKey: string;
	const keyPath = process.env.OCI_PRIVATE_KEY_PATH;
	const keyContent = process.env.OCI_PRIVATE_KEY;

	if (keyContent) {
		privateKey = keyContent;
	} else if (keyPath) {
		privateKey = readFileSync(resolve(keyPath.replace("~", process.env.HOME || "")), "utf-8");
	} else {
		throw new Error("Set OCI_PRIVATE_KEY or OCI_PRIVATE_KEY_PATH");
	}

	return {
		tenancyOcid: required("OCI_TENANCY_OCID"),
		userOcid: required("OCI_USER_OCID"),
		fingerprint: required("OCI_FINGERPRINT"),
		privateKey,
		region: required("OCI_REGION"),
		compartmentId: required("OCI_COMPARTMENT_ID"),
	};
}

/** Get the OCI API host for a service in a region. */
export function apiHost(service: string, region: string): string {
	return `${service}.${region}.oraclecloud.com`;
}

/** Build the keyId for OCI request signing. */
function keyId(creds: OciCredentials): string {
	return `${creds.tenancyOcid}/${creds.userOcid}/${creds.fingerprint}`;
}

/** Sign an OCI API request. */
export function signRequest(
	method: string,
	path: string,
	host: string,
	creds: OciCredentials,
	body?: string | Buffer,
): OciSignedHeaders {
	const now = new Date().toUTCString();
	const headersToSign: string[] = ["date", "(request-target)", "host"];
	const signingParts: Record<string, string> = {
		date: now,
		"(request-target)": `${method.toLowerCase()} ${path}`,
		host: host,
	};

	const result: OciSignedHeaders = {
		authorization: "",
		date: now,
		host: host,
	};

	// POST/PUT/PATCH require body headers
	if (body !== undefined && ["POST", "PUT", "PATCH"].includes(method.toUpperCase())) {
		const bodyBytes = typeof body === "string" ? Buffer.from(body) : body;
		const hasher = new Bun.CryptoHasher("sha256");
		hasher.update(bodyBytes);
		const bodyHash = hasher.digest("base64");

		headersToSign.push("content-type", "content-length", "x-content-sha256");
		signingParts["content-type"] = "application/json";
		signingParts["content-length"] = String(bodyBytes.length);
		signingParts["x-content-sha256"] = bodyHash;

		result["content-type"] = "application/json";
		result["content-length"] = String(bodyBytes.length);
		result["x-content-sha256"] = bodyHash;
	}

	// Build signing string
	const signingString = headersToSign.map((h) => `${h}: ${signingParts[h]}`).join("\n");

	// RSA-SHA256 signature
	const signer = createSign("RSA-SHA256");
	signer.update(signingString);
	const signature = signer.sign(creds.privateKey, "base64");

	result.authorization = [
		`Signature version="1"`,
		`keyId="${keyId(creds)}"`,
		`algorithm="rsa-sha256"`,
		`headers="${headersToSign.join(" ")}"`,
		`signature="${signature}"`,
	].join(",");

	return result;
}

/** Make an authenticated OCI API request. */
export async function ociRequest(
	method: string,
	service: string,
	path: string,
	creds: OciCredentials,
	body?: Record<string, unknown>,
): Promise<Response> {
	const host = apiHost(service, creds.region);
	const bodyStr = body ? JSON.stringify(body) : undefined;
	const headers = signRequest(method, path, host, creds, bodyStr);

	const url = `https://${host}${path}`;
	const response = await fetch(url, {
		method,
		headers: headers as unknown as HeadersInit,
		body: bodyStr,
	});

	return response;
}
