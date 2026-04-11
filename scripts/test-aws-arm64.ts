#!/usr/bin/env bun
/**
 * E2E test: ARM64 CHR ENA networking via extra-nic.npk injection.
 *
 * Verifies that injecting extra-nic.npk into the ARM64 image gives working
 * ENA networking on AWS EC2 Graviton (t4g.small). The test is simple:
 * if RouterOS responds on port 80 after boot, ENA is working.
 *
 * Flow:
 *   1. Upload pre-built image (with extra-nic injected) to S3
 *   2. ImportSnapshot → EBS snapshot → register AMI
 *   3. Launch t4g.small (ARM64 Graviton)
 *   4. Open port 80, poll http://<ip>/ until RouterOS responds (= ENA works)
 *   5. Terminate + deregister AMI
 *
 * Prerequisite: chr-<ver>-arm64.img must exist in OUTPUT_DIR, built with
 * extra-nic injected (make convert-aws on Linux, or via GitHub Actions CI).
 *
 * Usage:
 *   bun run scripts/test-aws-arm64.ts
 *   OUTPUT_DIR=Machines bun run scripts/test-aws-arm64.ts
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	AuthorizeSecurityGroupIngressCommand,
	DescribeInstanceStatusCommand,
	type EC2Client,
	GetConsoleOutputCommand,
} from "@aws-sdk/client-ec2";
import type { S3Client } from "@aws-sdk/client-s3";
import {
	createEC2Client,
	createS3Client,
	resolveRegion,
	verifyCredentials,
} from "../src/aws/auth.ts";
import {
	deleteSnapshot,
	deregisterImage,
	importSnapshot,
	registerImage,
	waitForImportSnapshot,
} from "../src/aws/image.ts";
import {
	getInstancePublicIp,
	instanceTypeForArch,
	launchInstance,
	terminateInstance,
	waitForInstance,
} from "../src/aws/instance.ts";
import { ensureSecurityGroup, getDefaultVpcId, lockDownSecurityGroup } from "../src/aws/network.ts";
import { bucketName, ensureBucket, uploadObject } from "../src/aws/s3.ts";
import { chrImageName, resolveVersion } from "../src/versions.ts";

const OUTPUT_DIR = process.env.OUTPUT_DIR || "Machines";
const ARCH = "arm64";
const ENA_POLL_TIMEOUT_MS = 20 * 60 * 1000; // 20 min: first-boot install + reboot + RouterOS start
const ENA_POLL_INTERVAL_MS = 20_000;

console.log("=== AWS ARM64 ENA Networking Test ===\n");
console.log("Tests that extra-nic.npk injection gives working ENA on EC2 Graviton.\n");

// Verify AWS credentials
const region = resolveRegion();
const ctx = await verifyCredentials(region);
console.log(`AWS account: ${ctx.accountId}  region: ${region}`);

// Locate the pre-built image (inject step done by CI before this script)
const version = await resolveVersion("stable");
const imageName = chrImageName(version, ARCH); // chr-X.Y.Z-arm64
const rawImage = join(OUTPUT_DIR, `${imageName}.img`);
if (!existsSync(rawImage)) {
	console.error(`\nImage not found: ${rawImage}`);
	console.error("Run: make convert-aws CHR_VERSION=stable  (requires Linux for injection)");
	process.exit(1);
}
console.log(`Image: ${rawImage}\n`);

const ec2: EC2Client = createEC2Client(region);
const s3: S3Client = createS3Client(region);

let instanceId: string | undefined;
let amiId: string | undefined;
let snapshotId: string | undefined;
let sgId: string | undefined;

try {
	// --- Upload ---
	console.log("Step 1: Upload image to S3");
	const bucket = bucketName(region);
	await ensureBucket(s3, bucket, region);
	const objectKey = await uploadObject(s3, bucket, rawImage);

	// --- Import snapshot ---
	console.log("\nStep 2: ImportSnapshot → EBS snapshot (5–15 min)");
	const taskId = await importSnapshot(ec2, {
		bucket,
		objectKey,
		arch: ARCH,
		description: `chr-armed test ${imageName}`,
	});
	snapshotId = await waitForImportSnapshot(ec2, taskId);

	// --- Register AMI ---
	console.log("\nStep 3: Register AMI");
	const testAmiName = `chr-armed-test-${imageName}-${Date.now()}`;
	amiId = await registerImage(ec2, snapshotId, {
		name: testAmiName,
		description: `chr-armed ENA test - ${imageName}`,
		arch: ARCH,
	});

	// --- Network ---
	console.log("\nStep 4: Setup security group (locked down)");
	const vpcId = await getDefaultVpcId(ec2);
	sgId = await ensureSecurityGroup(ec2, vpcId);
	await lockDownSecurityGroup(ec2, sgId);

	// --- Launch ---
	console.log("\nStep 5: Launch t4g.small (ARM64 Graviton)");
	const instanceType = instanceTypeForArch(ARCH);
	instanceId = await launchInstance(ec2, {
		imageId: amiId,
		instanceType,
		securityGroupId: sgId,
		displayName: `chr-armed-ena-test-${ARCH}`,
	});
	await waitForInstance(ec2, instanceId);

	// Open ports 22, 80, 8728 — for maximum diagnostic coverage
	console.log("\nStep 6: Open ports 22/80/8728 for ENA connectivity test");
	await ec2.send(
		new AuthorizeSecurityGroupIngressCommand({
			GroupId: sgId,
			IpPermissions: [22, 80, 8728].map((port) => ({
				IpProtocol: "tcp",
				FromPort: port,
				ToPort: port,
				IpRanges: [{ CidrIp: "0.0.0.0/0", Description: "chr-armed ENA test" }],
			})),
		}),
	);

	// Wait for public IP (assigned at launch but may take a few seconds to propagate)
	let publicIp: string | null = null;
	for (let i = 0; i < 10; i++) {
		publicIp = await getInstancePublicIp(ec2, instanceId);
		if (publicIp) break;
		await Bun.sleep(3000);
	}
	if (!publicIp) throw new Error("Instance has no public IP after 30s");
	console.log(`Instance: ${instanceId}  IP: ${publicIp}`);

	// --- ENA test: poll RouterOS WebFig ---
	console.log("\nStep 7: Polling http://{ip}/ for ENA networking...");
	console.log("  RouterOS first-boot: installs extra-nic.npk → reboots → ENA appears.");
	console.log(
		`  Timeout: ${ENA_POLL_TIMEOUT_MS / 60_000} min  Interval: ${ENA_POLL_INTERVAL_MS / 1000}s\n`,
	);

	const deadline = Date.now() + ENA_POLL_TIMEOUT_MS;
	const startMs = Date.now();
	let enaWorking = false;
	let consoleDumped = false;

	// Helper: attempt a TCP connection via fetch, return status or error class
	const tryPort = async (port: number): Promise<"ok" | "refused" | "dark"> => {
		const url = port === 80 ? `http://${publicIp}/` : `http://${publicIp}:${port}/`;
		try {
			const resp = await fetch(url, {
				signal: AbortSignal.timeout(4000),
				redirect: "manual",
			});
			if (resp.status > 0) return "ok";
		} catch (e: unknown) {
			const msg = e instanceof Error ? e.message : String(e);
			if (msg.includes("ECONNREFUSED") || msg.includes("refused")) return "refused";
		}
		return "dark";
	};

	while (Date.now() < deadline) {
		const elapsed = Math.round((Date.now() - startMs) / 1000);
		const remaining = Math.round((deadline - Date.now()) / 1000);

		// Try all three RouterOS ports in parallel
		const [s80, s22, s8728] = await Promise.all([tryPort(80), tryPort(22), tryPort(8728)]);
		process.stdout.write(
			`\r  ${elapsed}s: p80=${s80} p22=${s22} p8728=${s8728}  (${remaining}s left)`,
		);

		if (s80 === "ok" || s22 === "ok" || s8728 === "ok") {
			enaWorking = true;
			console.log(
				`\n  Response from RouterOS: p80=${s80} p22=${s22} p8728=${s8728} — ENA is working!`,
			);
			break;
		}

		// Dump console output + instance status at ~5 min for diagnostics
		if (!consoleDumped && elapsed >= 300) {
			consoleDumped = true;
			console.log("\n\n  [Diagnostics at 5 min mark]");

			// EC2 console output
			try {
				const out = await ec2.send(
					new GetConsoleOutputCommand({ InstanceId: instanceId, Latest: true }),
				);
				const raw = out.Output ? Buffer.from(out.Output, "base64") : Buffer.alloc(0);
				console.log(`  Console output: ${raw.length} bytes`);
				if (raw.length > 0) {
					// Show first 200 bytes as hex to detect control chars
					console.log(`  First bytes (hex): ${raw.slice(0, 200).toString("hex")}`);
					const visible = raw.toString("utf8").replace(/[^\x20-\x7E\n\r\t]/g, ".");
					console.log("  --- Console text (non-printable → '.') ---");
					console.log(visible.slice(-2000));
					console.log("  ---");
				}
			} catch (e) {
				console.log(`  (GetConsoleOutput failed: ${e})`);
			}

			// Instance status checks
			try {
				const status = await ec2.send(
					new DescribeInstanceStatusCommand({
						InstanceIds: [instanceId ?? ""],
						IncludeAllInstances: true,
					}),
				);
				const s = status.InstanceStatuses?.[0];
				console.log(
					`  Instance status: system=${s?.SystemStatus?.Status} instance=${s?.InstanceStatus?.Status} state=${s?.InstanceState?.Name}`,
				);
			} catch (e) {
				console.log(`  (DescribeInstanceStatus failed: ${e})`);
			}
			console.log();
		}

		await Bun.sleep(ENA_POLL_INTERVAL_MS);
	}
	console.log(); // newline after progress line

	if (enaWorking) {
		console.log("\n✅ PASS: ENA networking is WORKING");
		console.log(`   extra-nic.npk injection succeeded - RouterOS responded at http://${publicIp}/`);
	} else {
		console.error("\n❌ FAIL: ENA networking did NOT come up after 20 minutes");
		console.error("   extra-nic.npk injection may not have been applied, or first-boot failed");
		process.exitCode = 1;
	}
} finally {
	console.log("\n--- Cleanup ---");

	if (instanceId) {
		await terminateInstance(ec2, instanceId).catch((e: Error) =>
			console.error(`  Terminate failed: ${e.message}`),
		);
	}

	if (sgId) {
		// Re-lock so the SG is clean for next run
		await lockDownSecurityGroup(ec2, sgId).catch((e: Error) =>
			console.error(`  SG lockdown failed: ${e.message}`),
		);
	}

	if (amiId) {
		await deregisterImage(ec2, amiId).catch((e: Error) =>
			console.error(`  Deregister AMI failed: ${e.message}`),
		);
	}

	if (snapshotId) {
		await deleteSnapshot(ec2, snapshotId).catch((e: Error) =>
			console.error(`  Delete snapshot failed: ${e.message}`),
		);
	}

	console.log("Done.");
}
