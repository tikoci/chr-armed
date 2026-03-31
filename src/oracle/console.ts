/**
 * Oracle Cloud serial console connection management.
 *
 * Provides access to an instance's serial console via SSH, without requiring
 * public network connectivity. Used to configure RouterOS before opening ports.
 *
 * Workflow: create connection → wait for ACTIVE → SSH to console → send commands → delete
 *
 * API Reference: https://docs.oracle.com/en-us/iaas/api/#/en/iaas/latest/InstanceConsoleConnection/
 */

import { type OciCredentials, ociRequest } from "./auth.ts";

const SERVICE = "iaas";

export interface ConsoleConnectionInfo {
	id: string;
	instanceId: string;
	lifecycleState: string;
	connectionString: string;
	vncConnectionString: string;
}

/** Create a serial console connection to an instance. */
export async function createConsoleConnection(
	creds: OciCredentials,
	instanceId: string,
	sshPublicKey: string,
): Promise<ConsoleConnectionInfo> {
	console.log(`Creating console connection for ${instanceId}`);

	const body = {
		instanceId,
		publicKey: sshPublicKey,
	};

	const response = await ociRequest(
		"POST",
		SERVICE,
		"/20160918/instanceConsoleConnections",
		creds,
		body,
	);
	if (!response.ok) {
		throw new Error(`Console connection failed: ${response.status} ${await response.text()}`);
	}

	const conn = (await response.json()) as ConsoleConnectionInfo;
	console.log(`Console connection created: ${conn.id} (state: ${conn.lifecycleState})`);
	return conn;
}

/** Wait for console connection to become ACTIVE. */
export async function waitForConsoleConnection(
	creds: OciCredentials,
	connectionId: string,
	timeoutMs = 120_000,
	pollIntervalMs = 5_000,
): Promise<ConsoleConnectionInfo> {
	const start = Date.now();

	while (Date.now() - start < timeoutMs) {
		const response = await ociRequest(
			"GET",
			SERVICE,
			`/20160918/instanceConsoleConnections/${connectionId}`,
			creds,
		);
		if (!response.ok) {
			throw new Error(`Console connection status check failed: ${response.status}`);
		}

		const conn = (await response.json()) as ConsoleConnectionInfo;
		if (conn.lifecycleState === "ACTIVE") {
			console.log(`Console connection active: ${conn.id}`);
			return conn;
		}
		if (conn.lifecycleState === "FAILED") {
			throw new Error(`Console connection failed for ${connectionId}`);
		}

		await Bun.sleep(pollIntervalMs);
	}

	throw new Error(`Console connection timed out after ${timeoutMs / 1000}s`);
}

/** Delete a console connection. */
export async function deleteConsoleConnection(
	creds: OciCredentials,
	connectionId: string,
): Promise<void> {
	console.log(`Deleting console connection: ${connectionId}`);
	const response = await ociRequest(
		"DELETE",
		SERVICE,
		`/20160918/instanceConsoleConnections/${connectionId}`,
		creds,
	);
	if (!response.ok && response.status !== 404) {
		throw new Error(`Console connection delete failed: ${response.status}`);
	}
}

/**
 * Send commands to RouterOS via the serial console SSH connection.
 *
 * The OCI console connectionString is an SSH command like:
 *   ssh -o ProxyCommand='ssh -W %h:%p ...' ocid1.instance...
 *
 * We parse it and use Bun.spawn to execute SSH with the commands piped to stdin.
 * RouterOS serial console accepts .rsc script input line by line.
 */
export async function sendConsoleCommands(
	connectionString: string,
	commands: string[],
	sshKeyPath?: string,
): Promise<string> {
	// The connectionString from OCI looks like:
	// ssh -o ProxyCommand='ssh -W %h:%p -p 443 ocid1...@instance-console.us-sanjose-1...'
	//   ocid1.instance...@instance-console.us-sanjose-1...
	// We need to execute it with our SSH key and pipe commands

	const keyPath = sshKeyPath || findDefaultSshKey();
	if (!keyPath) {
		throw new Error("No SSH private key found. Provide path or ensure ~/.ssh/id_* exists.");
	}

	// Build the script to send — RouterOS accepts commands line by line
	// Add a delay marker and a known output to detect completion
	const script = [
		"", // empty line to clear any prompt
		...commands,
		':put "---CHR-ARMED-DONE---"',
	].join("\n");

	console.log(`Sending ${commands.length} commands via serial console...`);

	// Parse the connection string into SSH args
	const sshArgs = parseConnectionString(connectionString, keyPath);

	const proc = Bun.spawn(["ssh", ...sshArgs], {
		stdin: new Blob([`${script}\n`]),
		stdout: "pipe",
		stderr: "pipe",
		env: {
			...process.env,
			// Disable host key checking for console connections
			SSH_AUTH_SOCK: "",
		},
	});

	// Read output with timeout
	const timeout = setTimeout(() => proc.kill(), 60_000);
	const stdout = await new Response(proc.stdout).text();
	const stderr = await new Response(proc.stderr).text();
	clearTimeout(timeout);

	if (stderr && !stderr.includes("Warning")) {
		console.warn(`Console stderr: ${stderr.slice(0, 200)}`);
	}

	return stdout;
}

/** Parse OCI console connection string into SSH arguments. */
function parseConnectionString(connectionString: string, keyPath: string): string[] {
	// Extract the ProxyCommand and target from the connection string
	const proxyMatch = connectionString.match(/ProxyCommand='([^']+)'/);
	const targetMatch = connectionString.match(/'\s+(\S+@\S+)\s*$/);

	if (!proxyMatch || !targetMatch) {
		throw new Error(`Cannot parse console connection string: ${connectionString}`);
	}

	return [
		"-i",
		keyPath,
		"-o",
		"StrictHostKeyChecking=no",
		"-o",
		"UserKnownHostsFile=/dev/null",
		"-o",
		`ProxyCommand=${proxyMatch[1].replace("ssh ", `ssh -i ${keyPath} `)}`,
		"-o",
		"ServerAliveInterval=5",
		targetMatch[1],
	];
}

/** Find the default SSH private key. */
function findDefaultSshKey(): string | null {
	const { existsSync } = require("node:fs");
	const { join } = require("node:path");
	const home = process.env.HOME || "";
	const candidates = ["id_ed25519", "id_rsa", "id_ecdsa"];
	for (const name of candidates) {
		const path = join(home, ".ssh", name);
		if (existsSync(path)) return path;
	}
	return null;
}

/** Find the default SSH public key. */
export function findDefaultSshPublicKey(): string | null {
	const { existsSync, readFileSync } = require("node:fs");
	const { join } = require("node:path");
	const home = process.env.HOME || "";
	const candidates = ["id_ed25519.pub", "id_rsa.pub", "id_ecdsa.pub"];
	for (const name of candidates) {
		const path = join(home, ".ssh", name);
		if (existsSync(path)) return readFileSync(path, "utf-8").trim();
	}
	return null;
}
