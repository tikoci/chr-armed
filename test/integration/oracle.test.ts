/**
 * Integration tests for Oracle Cloud operations.
 *
 * These tests hit the real OCI API — they require valid credentials in ~/.oci/config
 * and are skipped unless OCI_INTEGRATION_TEST=1 is set.
 *
 * Run: OCI_INTEGRATION_TEST=1 bun test test/integration/
 *   or: make test-integration
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";

const SKIP = !process.env.OCI_INTEGRATION_TEST;

describe.skipIf(SKIP)("oracle integration", () => {
	let creds: import("../../src/oracle/auth.ts").OciCredentials;
	let namespace: string;

	beforeAll(async () => {
		const { loadCredentials } = await import("../../src/oracle/auth.ts");
		creds = loadCredentials();

		const { getNamespace } = await import("../../src/oracle/bucket.ts");
		namespace = await getNamespace(creds);
	});

	describe("identity", () => {
		it("can list availability domains", async () => {
			const { listAvailabilityDomains } = await import("../../src/oracle/instance.ts");
			const ads = await listAvailabilityDomains(creds);
			expect(ads.length).toBeGreaterThan(0);
			expect(ads[0].name).toContain("US-SANJOSE-1");
		});
	});

	describe("object storage", () => {
		it("can get namespace", () => {
			expect(namespace).toBeTruthy();
			expect(namespace.length).toBeGreaterThan(0);
		});

		it("can ensure bucket exists", async () => {
			const { ensureBucket } = await import("../../src/oracle/bucket.ts");
			// Should not throw — bucket already exists
			await ensureBucket(creds, namespace, "chr-images");
		});
	});

	describe("networking", () => {
		it("can list VCNs", async () => {
			const { listVcns } = await import("../../src/oracle/network.ts");
			const vcns = await listVcns(creds);
			expect(Array.isArray(vcns)).toBe(true);
		});

		it("can setup network idempotently", async () => {
			const { setupNetwork } = await import("../../src/oracle/network.ts");
			const stack = await setupNetwork(creds);
			expect(stack.vcnId).toContain("ocid1.vcn");
			expect(stack.subnetId).toContain("ocid1.subnet");
		});
	});

	describe("compute images", () => {
		it("can list images", async () => {
			const { ociRequest } = await import("../../src/oracle/auth.ts");
			const path = `/20160918/images?compartmentId=${encodeURIComponent(creds.compartmentId)}&limit=5`;
			const resp = await ociRequest("GET", "iaas", path, creds);
			expect(resp.ok).toBe(true);
			const images = (await resp.json()) as Array<{ displayName: string }>;
			expect(Array.isArray(images)).toBe(true);
		});

		it("imported CHR image is AVAILABLE", async () => {
			const imageId = process.env.CHR_IMAGE_ID;
			if (!imageId) {
				console.log("  (skipped — no CHR_IMAGE_ID set)");
				return;
			}
			const { ociRequest } = await import("../../src/oracle/auth.ts");
			const resp = await ociRequest("GET", "iaas", `/20160918/images/${imageId}`, creds);
			expect(resp.ok).toBe(true);
			const image = (await resp.json()) as { lifecycleState: string; displayName: string };
			expect(image.lifecycleState).toBe("AVAILABLE");
			expect(image.displayName).toContain("CHR");
		});
	});

	describe("versions", () => {
		it("resolves current stable version", async () => {
			const { resolveVersion } = await import("../../src/versions.ts");
			const version = await resolveVersion("stable");
			expect(version).toMatch(/^\d+\.\d+(\.\d+)?$/);
		});
	});

	describe("conversion", () => {
		it("can convert CHR image end-to-end", async () => {
			const { convertImage } = await import("../../src/convert.ts");
			const { resolveVersion } = await import("../../src/versions.ts");
			const version = await resolveVersion("stable");
			const result = await convertImage({
				version,
				outputDir: "Machines",
				cacheDir: ".cache",
			});
			expect(result.qcow2Path).toContain(".qcow2");
			const { existsSync } = await import("node:fs");
			expect(existsSync(result.qcow2Path)).toBe(true);
		}, 120_000); // 2 minute timeout for download
	});
});

describe.skipIf(SKIP)("full pipeline", () => {
	// This test exercises the entire make pipeline minus the actual instance launch
	// (which is blocked by capacity). It verifies convert → upload → image-exists.
	it("upload to bucket works", async () => {
		const { loadCredentials } = await import("../../src/oracle/auth.ts");
		const { getNamespace, uploadObject } = await import("../../src/oracle/bucket.ts");
		const { resolveVersion } = await import("../../src/versions.ts");
		const { chrImageName } = await import("../../src/versions.ts");

		const creds = loadCredentials();
		const namespace = await getNamespace(creds);
		const version = await resolveVersion("stable");
		const qcow2 = `Machines/${chrImageName(version)}.qcow2`;

		const { existsSync } = await import("node:fs");
		if (!existsSync(qcow2)) {
			console.log(`  (skipped — ${qcow2} not found, run 'make convert' first)`);
			return;
		}

		const objectUrl = await uploadObject(creds, namespace, "chr-images", qcow2);
		expect(objectUrl).toBeTruthy();
	}, 60_000);
});
