/**
 * Smoke test: verify OCI API connectivity using ~/.oci/config credentials.
 *
 * Tests:
 * 1. Load credentials from ~/.oci/config
 * 2. Get Object Storage namespace
 * 3. List availability domains
 * 4. Get tenancy details
 */

import { loadCredentials, ociRequest } from "../src/oracle/auth.ts";
import { getNamespace } from "../src/oracle/bucket.ts";
import { listAvailabilityDomains } from "../src/oracle/instance.ts";

async function main() {
	console.log("=== OCI API Connectivity Test ===\n");

	// 1. Load credentials
	console.log("1. Loading credentials from ~/.oci/config...");
	const creds = loadCredentials();
	console.log(`   Region: ${creds.region}`);
	console.log(`   User: ${creds.userOcid.slice(0, 30)}...`);
	console.log(`   Tenancy: ${creds.tenancyOcid.slice(0, 30)}...`);
	console.log(`   Fingerprint: ${creds.fingerprint}`);
	console.log(`   Compartment: ${creds.compartmentId.slice(0, 30)}...`);
	console.log("   ✓ Credentials loaded\n");

	// 2. Get Object Storage namespace
	console.log("2. Getting Object Storage namespace...");
	try {
		const namespace = await getNamespace(creds);
		console.log(`   Namespace: ${namespace}`);
		console.log("   ✓ Object Storage API works\n");
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : String(e);
		console.log(`   ✗ Failed: ${msg}\n`);
	}

	// 3. List availability domains
	console.log("3. Listing availability domains...");
	try {
		const ads = await listAvailabilityDomains(creds);
		for (const ad of ads) {
			console.log(`   - ${ad.name}`);
		}
		console.log(`   ✓ ${ads.length} availability domain(s) found\n`);
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : String(e);
		console.log(`   ✗ Failed: ${msg}\n`);
	}

	// 4. List buckets (to see if any exist)
	console.log("4. Listing existing buckets...");
	try {
		const namespace = await getNamespace(creds);
		const response = await ociRequest(
			"GET",
			"objectstorage",
			`/n/${namespace}/b/?compartmentId=${encodeURIComponent(creds.compartmentId)}`,
			creds,
		);
		if (response.ok) {
			const buckets = (await response.json()) as Array<{ name: string }>;
			if (buckets.length === 0) {
				console.log("   (no buckets yet)");
			} else {
				for (const b of buckets) {
					console.log(`   - ${b.name}`);
				}
			}
			console.log("   ✓ Bucket listing works\n");
		} else {
			console.log(`   ✗ ${response.status}: ${await response.text()}\n`);
		}
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : String(e);
		console.log(`   ✗ Failed: ${msg}\n`);
	}

	console.log("=== Done ===");
}

main().catch(console.error);
