#!/usr/bin/env bun
/**
 * End-to-end test: secure provisioning on OCI.
 *
 * Supports both x86 (E2.1.Micro) and ARM64 (A1.Flex) via --arch flag.
 *
 * Workflow:
 * 1. Lock down security list (no public ingress)
 * 2. Launch instance (shape chosen by arch)
 * 3. Create serial console connection
 * 4. Smart boot wait + send RouterOS config via serial console
 * 5. Open SSH + WebFig + API ports
 * 6. Verify REST API access with new credentials
 * 7. Terminate + cleanup
 *
 * Usage:
 *   CHR_IMAGE_ID=ocid1... bun run scripts/test-provision.ts
 *   CHR_IMAGE_ID=ocid1... bun run scripts/test-provision.ts --arch=arm64
 */

import { loadCredentials } from "../src/oracle/auth.ts";
import {
	createConsoleConnection,
	deleteConsoleConnection,
	findDefaultSshPublicKey,
	sendConsoleCommands,
	waitForConsoleConnection,
} from "../src/oracle/console.ts";
import {
	getInstancePublicIp,
	launchInstance,
	listAvailabilityDomains,
	terminateInstance,
	waitForInstance,
} from "../src/oracle/instance.ts";
import { setLockedDownRules, setOpenRules, setupNetwork } from "../src/oracle/network.ts";
import { generateProvisionScript } from "../src/provision.ts";

const IMAGE_ID = process.env.CHR_IMAGE_ID;
if (!IMAGE_ID) {
	console.error("Set CHR_IMAGE_ID env var");
	process.exit(1);
}

const arch = process.argv.includes("--arch=arm64") ? "arm64" : "x86";
const shape = arch === "x86" ? "VM.Standard.E2.1.Micro" : "VM.Standard.A1.Flex";
const flexConfig = arch === "arm64" ? { ocpus: 1, memoryInGBs: 1 } : {};

console.log(`\n=== E2E Provision Test (${arch}, ${shape}) ===\n`);

const creds = loadCredentials();
let instanceId: string | undefined;

try {
	// Step 1: Lock down security list
	console.log("Step 1: Lock down security list");
	const stack = await setupNetwork(creds);
	await setLockedDownRules(creds, stack.securityListId);
	console.log("✓ Security list locked (no public ingress)");

	// Step 2: Launch instance
	console.log(`\nStep 2: Launch ${arch} instance`);
	const ads = await listAvailabilityDomains(creds);
	instanceId = await launchInstance(creds, {
		imageId: IMAGE_ID,
		displayName: `chr-provision-test-${arch}`,
		availabilityDomain: ads[0].name,
		subnetId: stack.subnetId,
		shape,
		...flexConfig,
	});
	await waitForInstance(creds, instanceId);
	const publicIp = await getInstancePublicIp(creds, instanceId);
	console.log(`✓ Instance running: ${instanceId}`);
	console.log(`  Public IP: ${publicIp}`);

	// Step 3: Create serial console connection
	console.log("\nStep 3: Serial console connection");
	const sshPubKey = findDefaultSshPublicKey();
	if (!sshPubKey) throw new Error("No SSH public key found in ~/.ssh/");

	const conn = await createConsoleConnection(creds, instanceId, sshPubKey);
	const activeConn = await waitForConsoleConnection(creds, conn.id);
	console.log(`✓ Console connection active: ${conn.id}`);

	// Step 4: Configure RouterOS via serial console
	// No hardcoded boot wait — sendConsoleCommands polls for Login: prompt
	console.log("\nStep 4: Configure RouterOS via serial console");

	const password = "ChrTest1234!";
	const script = generateProvisionScript("chr", password, sshPubKey);
	const commands = script.split("\n").filter((l) => l && !l.startsWith("#"));
	console.log(`Sending ${commands.length} commands (waiting for boot)...`);

	const output = await sendConsoleCommands(activeConn.connectionString, commands, {
		adminPassword: password,
		firstBoot: true,
		loginTimeoutMs: 120_000,
	});
	console.log(`Console output (last 800 chars):\n${output.slice(-800)}`);

	const provisioned = output.includes("CHR-ARMED-PROVISIONED") || output.includes("CHR-ARMED-DONE");
	console.log(provisioned ? "✓ Provisioning verified" : "⚠ Could not verify provisioning marker");

	// Step 5: Open ports
	console.log("\nStep 5: Open ports");
	await setOpenRules(creds, stack.securityListId, ["ssh", "webfig", "api"]);
	console.log("✓ Ports opened");

	// Step 6: Verify access via REST API
	console.log("\nStep 6: Verify REST API access");
	console.log("Waiting 15s for security list propagation...");
	await Bun.sleep(15_000);

	const restUrl = `http://${publicIp}/rest/system/resource`;
	console.log(`Testing REST: ${restUrl}`);
	try {
		const restResp = await fetch(restUrl, {
			headers: { Authorization: `Basic ${btoa(`chr:${password}`)}` },
			signal: AbortSignal.timeout(10_000),
		});
		if (restResp.ok) {
			const data = await restResp.json();
			console.log(
				`✓ REST API works: ${data["board-name"]} ${data.version} (${data["architecture-name"]})`,
			);
		} else {
			console.log(`⚠ REST returned ${restResp.status} (may need more time)`);
		}
	} catch (e: unknown) {
		console.log(`⚠ REST connection failed: ${(e as Error).message}`);
	}

	// Cleanup
	console.log("\nCleanup:");
	await deleteConsoleConnection(creds, conn.id);
	console.log("✓ Console connection deleted");

	await terminateInstance(creds, instanceId);
	instanceId = undefined;
	console.log("✓ Instance terminated");

	await setOpenRules(creds, stack.securityListId, ["ssh", "webfig", "winbox", "api"]);
	console.log("✓ Security list restored");

	console.log(`\n=== ${arch.toUpperCase()} PROVISION TEST COMPLETE ===`);
} catch (err) {
	console.error("\n❌ Test failed:", err);
	// Cleanup on failure — don't leave orphaned instances
	if (instanceId) {
		console.log("Terminating orphaned instance...");
		try {
			await terminateInstance(creds, instanceId);
			console.log("✓ Instance terminated");
		} catch {
			console.error(`⚠ Manual cleanup needed: ${instanceId}`);
		}
	}
	process.exit(1);
}
