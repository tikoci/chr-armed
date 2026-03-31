/**
 * RouterOS initial configuration orchestrator.
 *
 * Generates and applies initial RouterOS configuration via the OCI serial console.
 * This runs BEFORE the instance is exposed to the public internet.
 *
 * Flow:
 * 1. Instance boots with locked-down security list (no public ingress)
 * 2. Create OCI serial console connection
 * 3. Generate RouterOS .rsc configuration script
 * 4. Send script via serial console SSH
 * 5. Verify configuration applied
 * 6. Open requested ports on security list
 */

import { randomBytes } from "node:crypto";
import type { OciCredentials } from "./oracle/auth.ts";
import {
	createConsoleConnection,
	deleteConsoleConnection,
	findDefaultSshPublicKey,
	sendConsoleCommands,
	waitForConsoleConnection,
} from "./oracle/console.ts";
import { terminateInstance } from "./oracle/instance.ts";
import { setLockedDownRules, setOpenRules } from "./oracle/network.ts";

export interface ProvisionOptions {
	/** Instance OCID */
	instanceId: string;
	/** Security list OCID (for port management) */
	securityListId: string;
	/** Username to create (default: "chr") */
	username?: string;
	/** Password for the new user. Auto-generated if not provided. */
	password?: string;
	/** SSH public key string. Auto-detected from ~/.ssh if not provided. */
	sshPublicKey?: string;
	/** Port presets to open after hardening: "ssh", "webfig", "winbox", "api" */
	openPorts?: string[];
	/** Path to SSH private key for console connection */
	sshKeyPath?: string;
	/** Terminate instance if provisioning fails (avoids orphaned instances eating quota) */
	cleanupOnFailure?: boolean;
}

export interface ProvisionResult {
	username: string;
	password: string;
	sshKeyAdded: boolean;
	portsOpened: string[];
}

/** Generate a random password (alphanumeric, 16 chars). */
function generatePassword(): string {
	const chars = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
	const bytes = randomBytes(16);
	return Array.from(bytes)
		.map((b) => chars[b % chars.length])
		.join("");
}

/**
 * Generate RouterOS .rsc script for initial configuration.
 *
 * This script:
 * 1. Creates a new user with full privileges
 * 2. Sets a strong password
 * 3. Adds SSH public key (if provided)
 * 4. Disables the default admin user
 * 5. Sets basic firewall to drop all input except established+related
 */
export function generateProvisionScript(
	username: string,
	password: string,
	sshPublicKey?: string,
): string {
	const lines: string[] = [
		"# chr-armed initial configuration",
		`# Generated at ${new Date().toISOString()}`,
		"",
		"# Create management user with full access",
		`/user add name="${username}" password="${password}" group=full`,
		"",
	];

	if (sshPublicKey) {
		// RouterOS 7.x supports adding SSH keys inline
		lines.push(
			"# Add SSH public key for passwordless access",
			`/user ssh-keys add user="${username}" key="${sshPublicKey}"`,
			"",
		);
	}

	lines.push(
		"# Disable default admin user",
		"/user set [find name=admin] disabled=yes",
		"",
		"# Basic input firewall (allow management + established, drop the rest)",
		'/ip firewall filter add chain=input connection-state=established,related action=accept comment="chr-armed: allow established"',
		'/ip firewall filter add chain=input protocol=icmp action=accept comment="chr-armed: allow ICMP"',
		'/ip firewall filter add chain=input protocol=tcp dst-port=22 action=accept comment="chr-armed: SSH"',
		'/ip firewall filter add chain=input protocol=tcp dst-port=80,443 action=accept comment="chr-armed: WebFig"',
		'/ip firewall filter add chain=input protocol=tcp dst-port=8291 action=accept comment="chr-armed: WinBox"',
		'/ip firewall filter add chain=input protocol=tcp dst-port=8728,8729 action=accept comment="chr-armed: API"',
		'/ip firewall filter add chain=input action=drop comment="chr-armed: drop all other input"',
		"",
		"# Set system identity",
		'/system identity set name="CHR-OCI"',
		"",
		':put "---CHR-ARMED-PROVISIONED---"',
	);

	return lines.join("\n");
}

/**
 * Provision a RouterOS instance via OCI serial console.
 *
 * This is the main orchestration function that:
 * 1. Locks down the security list
 * 2. Creates a console connection
 * 3. Handles first-boot flow (license, admin password) via serial console
 * 4. Sends provisioning commands (add user, SSH key, firewall)
 * 5. Opens the requested ports
 * 6. Cleans up the console connection
 */
export async function provisionInstance(
	creds: OciCredentials,
	opts: ProvisionOptions,
): Promise<ProvisionResult> {
	const username = opts.username || "chr";
	const password = opts.password || generatePassword();
	const sshPublicKey = opts.sshPublicKey || findDefaultSshPublicKey() || undefined;
	const openPorts = opts.openPorts || ["ssh"];

	console.log("\n=== RouterOS Provisioning ===\n");

	try {
		return await _doProvision(creds, opts, { username, password, sshPublicKey, openPorts });
	} catch (err) {
		if (opts.cleanupOnFailure) {
			console.error(`\n✗ Provisioning failed: ${err instanceof Error ? err.message : err}`);
			console.log("Cleaning up: terminating instance (--cleanup-on-failure is set)...");
			try {
				await terminateInstance(creds, opts.instanceId);
				console.log("✓ Instance terminated");
			} catch (cleanupErr) {
				console.error(
					`⚠ Instance cleanup failed: ${cleanupErr instanceof Error ? cleanupErr.message : cleanupErr}`,
				);
				console.error(`  Manually terminate: ${opts.instanceId}`);
			}
		}
		throw err;
	}
}

async function _doProvision(
	creds: OciCredentials,
	opts: ProvisionOptions,
	resolved: {
		username: string;
		password: string;
		sshPublicKey: string | undefined;
		openPorts: string[];
	},
): Promise<ProvisionResult> {
	const { username, password, sshPublicKey, openPorts } = resolved;

	// Step 1: Lock down security list
	console.log("Step 1: Locking down security list...");
	await setLockedDownRules(creds, opts.securityListId);

	// Step 2: Create console connection
	console.log("\nStep 2: Creating serial console connection...");
	if (!sshPublicKey) {
		throw new Error("SSH public key required for console connection. Check ~/.ssh/id_*.pub");
	}

	const conn = await createConsoleConnection(creds, opts.instanceId, sshPublicKey);
	try {
		const activeConn = await waitForConsoleConnection(creds, conn.id);

		// Step 3: Connect to console and configure RouterOS
		// No hardcoded boot wait — sendConsoleCommands polls for the login
		// prompt with periodic Enter presses, covering variable boot times.
		console.log("\nStep 3: Connecting to serial console (waiting for boot)...");

		// Generate provisioning commands (run after first-boot login)
		const script = generateProvisionScript(username, password, sshPublicKey);
		const commands = script.split("\n").filter((l) => l && !l.startsWith("#"));

		console.log("Sending configuration via serial console (first-boot)...");
		const output = await sendConsoleCommands(activeConn.connectionString, commands, {
			sshKeyPath: opts.sshKeyPath,
			adminPassword: password,
			firstBoot: true,
			loginTimeoutMs: 120_000, // 2 min covers SSH + boot
		});

		const success = output.includes("CHR-ARMED-PROVISIONED") || output.includes("CHR-ARMED-DONE");
		if (success) {
			console.log("✓ Configuration applied successfully");
		} else {
			console.warn("⚠ Could not verify configuration (output may be delayed)");
			console.log("Console output (last 500 chars):", output.slice(-500));
		}

		// Step 4: Open ports
		console.log(`\nStep 4: Opening ports: ${openPorts.join(", ")}...`);
		await setOpenRules(creds, opts.securityListId, openPorts);
	} finally {
		// Step 5: Clean up console connection
		console.log("\nStep 5: Cleaning up console connection...");
		await deleteConsoleConnection(creds, conn.id);
	}

	const result: ProvisionResult = {
		username,
		password,
		sshKeyAdded: !!sshPublicKey,
		portsOpened: openPorts,
	};

	console.log("\n=== Provisioning Complete ===");
	console.log(`Username: ${result.username}`);
	console.log(`Password: ${result.password}`);
	console.log(`SSH key:  ${result.sshKeyAdded ? "added" : "not added"}`);
	console.log(`Ports:    ${result.portsOpened.join(", ")}`);

	return result;
}
