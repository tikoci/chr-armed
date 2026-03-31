/**
 * AWS EC2 Serial Console access for RouterOS first-boot provisioning.
 *
 * Flow:
 * 1. Push ephemeral SSH public key via EC2 Instance Connect
 * 2. SSH to serial console endpoint: {instance-id}.port0@serial-console.ec2-instance-connect.{region}.aws
 * 3. Interact with RouterOS first-boot flow (same as OCI)
 *
 * Requirements:
 * - Serial console access enabled at account level (see setup.ts)
 * - IAM permission: ec2-instance-connect:SendSerialConsoleSSHPublicKey
 * - Instance must be running on Nitro (t4g, t3 both qualify)
 *
 * The ephemeral SSH key is valid for 60 seconds — must connect quickly after push.
 */

import { SendSerialConsoleSSHPublicKeyCommand } from "@aws-sdk/client-ec2-instance-connect";
import type { EC2InstanceConnectClient } from "@aws-sdk/client-ec2-instance-connect";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Push an SSH public key to the serial console and return SSH connection args. */
export async function setupSerialConsole(
	ec2ic: EC2InstanceConnectClient,
	instanceId: string,
	sshPublicKey: string,
	region: string,
): Promise<{ sshArgs: string[]; endpoint: string }> {
	console.log(`Pushing SSH key to serial console for ${instanceId}...`);

	await ec2ic.send(
		new SendSerialConsoleSSHPublicKeyCommand({
			InstanceId: instanceId,
			SerialPort: 0,
			SSHPublicKey: sshPublicKey,
		}),
	);

	console.log("✓ SSH key pushed (valid for 60 seconds)");

	const endpoint = `serial-console.ec2-instance-connect.${region}.aws`;
	const target = `${instanceId}.port0@${endpoint}`;

	return { sshArgs: [target], endpoint };
}

/**
 * Send commands to RouterOS via the AWS EC2 serial console.
 *
 * Uses the same prompt-detection approach as OCI console.ts:
 * - Send periodic Enter to find Login: prompt
 * - Handle first-boot flow (license, password change)
 * - Send provisioning commands
 *
 * The SSH key pushed via EC2 Instance Connect is ephemeral (60s).
 * This function must be called immediately after setupSerialConsole().
 */
export async function sendConsoleCommands(
	instanceId: string,
	region: string,
	commands: string[],
	opts: {
		sshKeyPath: string;
		adminPassword: string;
		firstBoot?: boolean;
		loginTimeoutMs?: number;
		sshPublicKey: string;
		ec2ic: EC2InstanceConnectClient;
	},
): Promise<string> {
	const password = opts.adminPassword;
	const isFirstBoot = opts.firstBoot !== false;
	const loginTimeout = opts.loginTimeoutMs ?? 120_000;

	// Push ephemeral SSH key (valid 60s — must connect immediately after)
	console.log(`Pushing SSH key to serial console for ${instanceId}...`);
	await opts.ec2ic.send(
		new SendSerialConsoleSSHPublicKeyCommand({
			InstanceId: instanceId,
			SerialPort: 0,
			SSHPublicKey: opts.sshPublicKey,
		}),
	);
	console.log("✓ SSH key pushed (valid for 60 seconds)");

	const endpoint = `serial-console.ec2-instance-connect.${region}.aws`;
	const target = `${instanceId}.port0@${endpoint}`;

	console.log(`Connecting to serial console: ${target}`);
	console.log(`Sending ${commands.length} commands (firstBoot=${isFirstBoot})...`);

	const sshArgs = [
		"-i", opts.sshKeyPath,
		"-o", "StrictHostKeyChecking=no",
		"-o", "UserKnownHostsFile=/dev/null",
		"-o", "ServerAliveInterval=5",
		"-tt",
		target,
	];

	const encoder = new TextEncoder();
	const decoder = new TextDecoder();

	const proc = Bun.spawn(["ssh", ...sshArgs], {
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
		env: { ...process.env, SSH_AUTH_SOCK: "", TERM: "dumb" },
	});

	const write = (text: string) => proc.stdin.write(encoder.encode(text));

	// Background reader accumulates stdout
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

	// Prompt matching with offset tracking (same as OCI console.ts)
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
			console.warn(`waitFor("${pattern}") timed out. Buffer tail: ${buffer.slice(-200).replace(/\r?\n/g, "\\n")}`);
		}
		return false;
	}

	// Wait for SSH to establish
	await Bun.sleep(3_000);

	// Send Enter presses until Login: appears (handles boot delay)
	const loginStart = Date.now();
	let loginFound = false;
	while (Date.now() - loginStart < loginTimeout) {
		write("\r");
		if (await waitFor("Login:", 5_000, true)) {
			loginFound = true;
			break;
		}
		if (streamDone) break;
	}
	if (!loginFound)
		throw new Error(`No login prompt after ${loginTimeout / 1000}s — boot may have failed`);

	if (isFirstBoot) {
		write("admin\r");
		if (!(await waitFor("Password:"))) throw new Error("No password prompt detected");
		await Bun.sleep(500);
		write("\r"); // empty password on first boot

		// RouterOS may show a software license prompt
		if (!(await waitFor("[Y/n]:", 15_000))) throw new Error("No license prompt detected");
		await Bun.sleep(500);
		write("n\r");

		if (!(await waitFor("new password>", 10_000))) throw new Error("No new password prompt");
		await Bun.sleep(500);
		write(`${password}\r`);

		if (!(await waitFor("repeat new password>", 10_000))) throw new Error("No repeat password prompt");
		await Bun.sleep(500);
		write(`${password}\r`);

		if (!(await waitFor("> ", 15_000))) {
			console.warn("Did not detect CLI prompt after password change");
		}
	} else {
		write("admin\r");
		if (!(await waitFor("Password:"))) throw new Error("No password prompt detected");
		write(`${password}\r`);
		if (!(await waitFor("> ", 15_000))) {
			console.warn("Did not detect CLI prompt after login");
		}
	}

	// Send each command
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

/**
 * Find SSH private key for serial console.
 * Priority: ~/.ssh/id_* keys.
 */
export function findDefaultSshKey(): string | null {
	const home = process.env.HOME || "";
	const candidates = ["id_ed25519", "id_rsa", "id_ecdsa"];
	for (const name of candidates) {
		const path = join(home, ".ssh", name);
		if (existsSync(path)) return path;
	}
	return null;
}

/** Find SSH public key. */
export function findDefaultSshPublicKey(): string | null {
	const home = process.env.HOME || "";
	const candidates = ["id_ed25519.pub", "id_rsa.pub", "id_ecdsa.pub"];
	for (const name of candidates) {
		const path = join(home, ".ssh", name);
		if (existsSync(path)) return readFileSync(path, "utf-8").trim();
	}
	return null;
}
