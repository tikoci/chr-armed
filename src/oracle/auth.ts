/**
 * OCI request signing for Oracle Cloud Infrastructure REST API.
 *
 * Implements the OCI request signature scheme:
 * https://docs.oracle.com/en-us/iaas/Content/API/Concepts/signingrequests.htm
 *
 * Uses RSA-SHA256 signatures over canonicalized headers.
 *
 * Credential resolution order:
 * 1. Environment variables (OCI_TENANCY_OCID, etc.) — for CI/GitHub Actions
 * 2. ~/.oci/config [DEFAULT] profile — standard OCI CLI config
 * 3. .env file in project root — loaded by Bun automatically
 *
 * compartmentId defaults to tenancyOcid (root compartment) if not set.
 */

import { createSign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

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

/** Parse an OCI CLI config file (INI format). Returns the [DEFAULT] profile. */
export function parseOciConfig(configPath?: string): Record<string, string> | null {
	const path = configPath || join(process.env.HOME || "", ".oci", "config");
	if (!existsSync(path)) return null;

	const text = readFileSync(path, "utf-8");
	const result: Record<string, string> = {};
	let inDefault = false;

	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "[DEFAULT]") {
			inDefault = true;
			continue;
		}
		if (trimmed.startsWith("[")) {
			inDefault = false;
			continue;
		}
		if (inDefault && trimmed.includes("=")) {
			const eqIdx = trimmed.indexOf("=");
			const key = trimmed.slice(0, eqIdx).trim();
			const value = trimmed.slice(eqIdx + 1).trim();
			result[key] = value;
		}
	}

	return Object.keys(result).length > 0 ? result : null;
}

function resolvePath(p: string): string {
	return resolve(p.replace(/^~/, process.env.HOME || ""));
}

/** Load private key from a file path, handling ~ expansion. */
function loadPrivateKey(keyPath: string): string {
	const resolved = resolvePath(keyPath);
	if (!existsSync(resolved)) {
		throw new Error(`Private key not found: ${resolved}`);
	}
	return readFileSync(resolved, "utf-8");
}

/**
 * Load OCI credentials. Resolution order:
 * 1. Environment variables (OCI_TENANCY_OCID, OCI_USER_OCID, etc.)
 * 2. ~/.oci/config [DEFAULT] profile
 *
 * compartmentId falls back to tenancyOcid (root compartment).
 */
export function loadCredentials(): OciCredentials {
	// Try env vars first
	if (process.env.OCI_TENANCY_OCID && process.env.OCI_USER_OCID) {
		return loadFromEnv();
	}

	// Fall back to ~/.oci/config
	const config = parseOciConfig();
	if (config) {
		return loadFromConfig(config);
	}

	throw new Error(
		"No OCI credentials found. Either:\n" +
			"  - Set OCI_TENANCY_OCID, OCI_USER_OCID, etc. environment variables\n" +
			"  - Run 'oci setup config' to create ~/.oci/config",
	);
}

/**
 * Get the path to the OCI API private key.
 * Checks OCI_PRIVATE_KEY_PATH env var, then ~/.oci/config key_file.
 */
export function getOciKeyPath(): string | null {
	const envPath = process.env.OCI_PRIVATE_KEY_PATH;
	if (envPath) return resolvePath(envPath);

	const config = parseOciConfig();
	if (config?.key_file) return resolvePath(config.key_file);

	// Fallback: check default location
	const defaultPath = join(process.env.HOME || "", ".oci", "oci_api_key.pem");
	if (existsSync(defaultPath)) return defaultPath;

	return null;
}

/**
 * Derive an OpenSSH public key from the OCI API RSA private key.
 * Uses `ssh-keygen -y -f <key>` which works on any RSA PEM key.
 * Returns the key string (e.g., "ssh-rsa AAAA...") or null on failure.
 */
export function deriveOciPublicKey(privateKeyPath?: string): string | null {
	const keyPath = privateKeyPath || getOciKeyPath();
	if (!keyPath || !existsSync(keyPath)) return null;

	try {
		const result = Bun.spawnSync(["ssh-keygen", "-y", "-f", keyPath]);
		if (result.exitCode === 0) {
			return result.stdout.toString().trim();
		}
	} catch {
		// ssh-keygen not available or key format incompatible
	}
	return null;
}

function loadFromEnv(): OciCredentials {
	const required = (key: string): string => {
		const val = process.env[key];
		if (!val) throw new Error(`Missing environment variable: ${key}`);
		return val;
	};

	let privateKey: string;
	const keyContent = process.env.OCI_PRIVATE_KEY;
	const keyPath = process.env.OCI_PRIVATE_KEY_PATH;

	if (keyContent) {
		privateKey = keyContent;
	} else if (keyPath) {
		privateKey = loadPrivateKey(keyPath);
	} else {
		throw new Error("Set OCI_PRIVATE_KEY or OCI_PRIVATE_KEY_PATH");
	}

	const tenancyOcid = required("OCI_TENANCY_OCID");
	return {
		tenancyOcid,
		userOcid: required("OCI_USER_OCID"),
		fingerprint: required("OCI_FINGERPRINT"),
		privateKey,
		region: required("OCI_REGION"),
		compartmentId: process.env.OCI_COMPARTMENT_ID || tenancyOcid,
	};
}

function loadFromConfig(config: Record<string, string>): OciCredentials {
	const required = (key: string): string => {
		const val = config[key];
		if (!val) throw new Error(`Missing key '${key}' in ~/.oci/config [DEFAULT]`);
		return val;
	};

	const keyPath = required("key_file");
	const privateKey = loadPrivateKey(keyPath);
	const tenancyOcid = required("tenancy");

	return {
		tenancyOcid,
		userOcid: required("user"),
		fingerprint: required("fingerprint"),
		privateKey,
		region: required("region"),
		compartmentId: config.compartment_id || process.env.OCI_COMPARTMENT_ID || tenancyOcid,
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
	contentType?: string,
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
		const ct = contentType || "application/json";

		headersToSign.push("content-type", "content-length", "x-content-sha256");
		signingParts["content-type"] = ct;
		signingParts["content-length"] = String(bodyBytes.length);
		signingParts["x-content-sha256"] = bodyHash;

		result["content-type"] = ct;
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
