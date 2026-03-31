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

import { type OciCredentials, deriveOciPublicKey, getOciKeyPath, ociRequest } from "./auth.ts";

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
 * Uses prompt detection (not fixed delays) to handle the RouterOS first-boot
 * flow reliably. Reads stdout asynchronously and waits for each expected prompt
 * before sending the next response.
 *
 * First-boot flow:
 * 1. Press Enter → wait for "Login:" → type admin
 * 2. Wait for "Password:" → Enter (empty)
 * 3. Wait for "[Y/n]:" → n (decline license)
 * 4. Wait for "new password>" → type password
 * 5. Wait for "repeat new password>" → type password again
 * 6. Wait for "> " → send provisioning commands
 *
 * Subsequent boot flow:
 * 1. Press Enter → wait for "Login:" → type admin
 * 2. Wait for "Password:" → type password
 * 3. Wait for "> " → send commands
 */
export async function sendConsoleCommands(
	connectionString: string,
	commands: string[],
	opts?: {
		sshKeyPath?: string;
		/** Password to set during first-boot, or to use for login on subsequent boots */
		adminPassword?: string;
		/** Whether this is a first-boot (needs license + password change flow) */
		firstBoot?: boolean;
		/** Max time in ms to wait for the login prompt (covers SSH + boot time). Default: 120s */
		loginTimeoutMs?: number;
	},
): Promise<string> {
	const keyPath = opts?.sshKeyPath || findDefaultSshKey();
	if (!keyPath) {
		throw new Error("No SSH private key found. Provide path or ensure ~/.ssh/id_* exists.");
	}

	const password = opts?.adminPassword || "changeme";
	const isFirstBoot = opts?.firstBoot !== false;
	const loginTimeout = opts?.loginTimeoutMs ?? 120_000;

	console.log(
		`Sending ${commands.length} commands via serial console (firstBoot=${isFirstBoot})...`,
	);

	const sshArgs = parseConnectionString(connectionString, keyPath);
	const encoder = new TextEncoder();
	const decoder = new TextDecoder();

	const proc = Bun.spawn(["ssh", "-tt", ...sshArgs], {
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
		env: { ...process.env, SSH_AUTH_SOCK: "", TERM: "dumb" },
	});

	const write = (text: string) => proc.stdin.write(encoder.encode(text));

	// Background reader accumulates all stdout into a buffer
	let buffer = "";
	let streamDone = false;
	const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
	const bgDone = (async () => {
		try {
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				if (value) buffer += decoder.decode(value, { stream: true });
			}
		} catch {
			/* stream closed */
		}
		streamDone = true;
	})();

	// Sequential prompt matching — each waitFor searches only NEW buffer content
	let matchOffset = 0;

	async function waitFor(pattern: string, timeoutMs = 30_000, quiet = false): Promise<boolean> {
		const start = Date.now();
		while (Date.now() - start < timeoutMs) {
			const idx = buffer.indexOf(pattern, matchOffset);
			if (idx >= 0) {
				matchOffset = idx + pattern.length;
				return true;
			}
			if (streamDone) return false;
			await Bun.sleep(500);
		}
		if (!quiet) {
			console.warn(
				`waitFor("${pattern}") timed out. Buffer tail: ${buffer.slice(-200).replace(/\r?\n/g, "\\n")}`,
			);
		}
		return false;
	}

	// --- Wait for login prompt ---
	// Use \r only (not \r\n) — on a serial console PTY, \r is Enter.
	// Sending \r\n causes two line endings: \r submits, \n submits again
	// (empty), which breaks password-change prompts.
	//
	// Instead of a hardcoded boot wait, we connect immediately and send
	// periodic Enter presses to solicit the login prompt. waitFor handles
	// variable boot times (RouterOS typically boots in 15-40s).
	await Bun.sleep(3_000); // minimal SSH establishment time

	// Send Enter presses every 5s until Login: appears (handles boot delay)
	const loginStart = Date.now();
	let loginFound = false;
	while (Date.now() - loginStart < loginTimeout) {
		write("\r");
		// Check for Login: after each nudge (poll every 500ms for up to 5s)
		if (await waitFor("Login:", 5_000, true)) {
			loginFound = true;
			break;
		}
		if (streamDone) break;
	}
	if (!loginFound)
		throw new Error(`No login prompt after ${loginTimeout / 1000}s — boot may have failed`);

	if (isFirstBoot) {
		// First-boot: admin + empty password → license → password change
		// Login: prompt already found by the boot-wait loop above
		write("admin\r");

		if (!(await waitFor("Password:"))) throw new Error("No password prompt detected");
		write("\r"); // empty password

		if (!(await waitFor("[Y/n]:"))) throw new Error("No license prompt detected");
		write("n\r");

		// Password change — wait for each prompt individually
		if (!(await waitFor("new password>"))) throw new Error("No new password prompt");
		await Bun.sleep(300);
		write(`${password}\r`);

		if (!(await waitFor("repeat new password>"))) throw new Error("No repeat password prompt");
		await Bun.sleep(300);
		write(`${password}\r`);

		if (!(await waitFor("> ", 15_000))) {
			console.warn("Did not detect CLI prompt after password change");
		}
	} else {
		// Subsequent boot: login with known password
		// Login: prompt already found by the boot-wait loop above
		write("admin\r");

		if (!(await waitFor("Password:"))) throw new Error("No password prompt detected");
		write(`${password}\r`);

		if (!(await waitFor("> ", 15_000))) {
			console.warn("Did not detect CLI prompt after login");
		}
	}

	// Send each command with delay (prompt-per-command is unreliable due to
	// multi-line output and repeated "> " in error messages)
	for (const cmd of commands) {
		write(`${cmd}\r`);
		await Bun.sleep(1_500);
	}

	// Completion marker
	write(':put "---CHR-ARMED-DONE---"\r');
	await waitFor("CHR-ARMED-DONE", 10_000);

	// Clean shutdown
	proc.stdin.end();
	const killTimeout = setTimeout(() => proc.kill(), 10_000);
	await proc.exited;
	clearTimeout(killTimeout);
	await Promise.race([bgDone, Bun.sleep(2_000)]);

	const stderr = await new Response(proc.stderr).text();
	if (stderr && !stderr.includes("Warning") && !stderr.includes("known_hosts")) {
		console.warn(`Console stderr: ${stderr.slice(0, 300)}`);
	}

	return buffer;
}

/** Parse OCI console connection string into SSH arguments. */
function parseConnectionString(connectionString: string, keyPath: string): string[] {
	// Connection string format:
	// ssh -o ProxyCommand='ssh -W %h:%p -p 443 <conn-ocid>@instance-console.<region>...' <instance-ocid>
	const proxyMatch = connectionString.match(/ProxyCommand='([^']+)'/);
	const targetMatch = connectionString.match(/'\s+(\S+)\s*$/);

	if (!proxyMatch || !targetMatch) {
		throw new Error(`Cannot parse console connection string: ${connectionString}`);
	}

	// Inject key + host-key options into the ProxyCommand's inner ssh too
	// OCI serial console uses ssh-rsa which modern OpenSSH disables by default
	const sshOpts = [
		`-i ${keyPath}`,
		"-o StrictHostKeyChecking=no",
		"-o UserKnownHostsFile=/dev/null",
		"-o HostKeyAlgorithms=+ssh-rsa",
		"-o PubkeyAcceptedAlgorithms=+ssh-rsa",
	].join(" ");

	const proxyCmd = proxyMatch[1].replace("ssh ", `ssh ${sshOpts} `);

	return [
		"-i",
		keyPath,
		"-o",
		"StrictHostKeyChecking=no",
		"-o",
		"UserKnownHostsFile=/dev/null",
		"-o",
		"HostKeyAlgorithms=+ssh-rsa",
		"-o",
		"PubkeyAcceptedAlgorithms=+ssh-rsa",
		"-o",
		`ProxyCommand=${proxyCmd}`,
		"-o",
		"ServerAliveInterval=5",
		targetMatch[1],
	];
}

/**
 * Find an SSH private key for console connections.
 * Priority: ~/.ssh/id_* → OCI API key (~/.oci/oci_api_key.pem)
 */
function findDefaultSshKey(): string | null {
	const { existsSync } = require("node:fs");
	const { join } = require("node:path");
	const home = process.env.HOME || "";
	const candidates = ["id_ed25519", "id_rsa", "id_ecdsa"];
	for (const name of candidates) {
		const path = join(home, ".ssh", name);
		if (existsSync(path)) return path;
	}
	// Fall back to OCI API key (RSA PEM, usable by SSH directly)
	return getOciKeyPath();
}

/**
 * Find an SSH public key for console connection auth + RouterOS import.
 * Priority: ~/.ssh/id_*.pub → derived from OCI API key via ssh-keygen
 */
export function findDefaultSshPublicKey(): string | null {
	const { existsSync, readFileSync } = require("node:fs");
	const { join } = require("node:path");
	const home = process.env.HOME || "";
	const candidates = ["id_ed25519.pub", "id_rsa.pub", "id_ecdsa.pub"];
	for (const name of candidates) {
		const path = join(home, ".ssh", name);
		if (existsSync(path)) return readFileSync(path, "utf-8").trim();
	}
	// Fall back: derive public key from OCI API private key
	return deriveOciPublicKey();
}
