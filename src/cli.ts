#!/usr/bin/env bun
/**
 * chr-armed CLI — Deploy MikroTik RouterOS CHR on Oracle Cloud.
 *
 * Usage:
 *   chr-armed <command> [channel] [options]
 *   bunx chr-armed <command> [channel] [options]
 *
 * Quick start:
 *   chr-armed convert stable --arch=arm64
 *   chr-armed upload stable --arch=arm64
 *   chr-armed import stable --arch=arm64
 *   chr-armed setup-network
 *   chr-armed launch stable --arch=arm64
 *   chr-armed provision --ports=ssh,webfig,api
 *   chr-armed ssh
 *
 * Run 'chr-armed help' for full command reference.
 * Run 'chr-armed docs' to view the OCI setup guide.
 */

import { convertImage } from "./convert.ts";
import {
	type Arch,
	type Channel,
	chrImageName,
	resolveAllVersions,
	resolveVersion,
} from "./versions.ts";

const commands = [
	"help",
	"docs",
	"version",
	"convert",
	"upload",
	"import",
	"setup-network",
	"teardown-network",
	"launch",
	"provision",
	"open-ports",
	"close-ports",
	"terminate",
	"ssh",
] as const;
type Command = (typeof commands)[number];

function usage(): never {
	console.log(`chr-armed — Deploy MikroTik RouterOS CHR on Oracle Cloud

Usage: chr-armed <command> [channel] [options]

Commands:
  help                Show this help message
  docs                Show the OCI setup guide (OCI.md)

  Image Pipeline:
    version <channel>       Show latest CHR version (stable, long-term, testing, development)
    convert <channel>       Download and convert CHR image to QCOW2
    upload <channel>        Upload QCOW2 to OCI Object Storage
    import <channel>        Import image into OCI Compute

  Infrastructure:
    setup-network           Create VCN, subnet, security list, internet gateway
    teardown-network        Delete chr-armed network resources
    launch <channel>        Launch a CHR instance
    provision               Configure RouterOS via serial console (first-boot)
    open-ports              Open firewall ports on security list
    close-ports             Lock down security list (egress only)

  Instance:
    terminate [ocid]        Terminate a running instance
    ssh [ocid]              SSH into a running instance

Options:
  --arch=arm64|x86          Architecture (default: arm64)
  --ports=ssh,webfig,api    Port presets to open (provision/open-ports)
  --user=<name>             Username to create (provision) or connect as (ssh)
  --cleanup-on-failure      Terminate instance if provisioning fails
  --key=<path>              SSH private key path (ssh command)
  --output <dir>            Output directory (convert/upload, default: Machines)
  --cache <dir>             Cache directory (convert, default: .cache)

Environment:
  CHR_IMAGE_ID              OCI image OCID (required for launch)
  CHR_INSTANCE_ID           OCI instance OCID (required for provision, optional for ssh/terminate)

Prerequisites:
  - Bun runtime (https://bun.sh)
  - qemu-img (brew install qemu / apt install qemu-utils)
  - OCI account with ~/.oci/config (run: oci setup config)

Full setup guide: chr-armed docs (or see OCI.md)`);
	process.exit(0);
}

function usageError(): never {
	console.error("Usage: chr-armed <command> [channel] [options]");
	console.error("Run 'chr-armed help' for full command reference.");
	process.exit(1);
}

function parseChannel(arg: string | undefined): Channel {
	const valid: Channel[] = ["stable", "long-term", "testing", "development"];
	if (!arg || !valid.includes(arg as Channel)) {
		console.error(`Invalid channel: ${arg}. Must be one of: ${valid.join(", ")}`);
		process.exit(1);
	}
	return arg as Channel;
}

async function main() {
	const args = process.argv.slice(2);
	// Separate flags (--key=value) from positional args
	const flags = args.filter((a) => a.startsWith("--"));
	const positional = args.filter((a) => !a.startsWith("--"));
	const command = positional[0] as Command;

	if (!command || !commands.includes(command)) usageError();

	// Commands that don't require a channel argument
	const noChannelCommands: Command[] = [
		"help",
		"docs",
		"setup-network",
		"teardown-network",
		"provision",
		"open-ports",
		"close-ports",
		"terminate",
		"ssh",
	];
	const channel = noChannelCommands.includes(command)
		? ("stable" as Channel)
		: parseChannel(positional[1]);

	// Parse --arch flag (default: arm64)
	const archArg = flags.find((a) => a.startsWith("--arch="));
	const arch: Arch = archArg?.replace("--arch=", "") === "x86" ? "x86" : "arm64";

	switch (command) {
		case "help":
			usage();
			break;

		case "docs": {
			// Show OCI.md in a pager-friendly way
			const { existsSync, readFileSync } = await import("node:fs");
			const { join, dirname } = await import("node:path");

			// Find OCI.md relative to this script (works installed or local)
			const candidates = [join(dirname(import.meta.dir), "OCI.md"), join(process.cwd(), "OCI.md")];
			const docPath = candidates.find((p) => existsSync(p));

			if (docPath) {
				const content = readFileSync(docPath, "utf-8");
				// Use less if available, otherwise just print
				if (process.stdout.isTTY) {
					const less = Bun.spawn(["less", "-R"], {
						stdin: "pipe",
						stdout: "inherit",
						stderr: "inherit",
					});
					less.stdin.write(content);
					less.stdin.end();
					await less.exited;
				} else {
					console.log(content);
				}
			} else {
				console.log("OCI.md not found locally.");
				console.log("View online: https://github.com/tikoci/chr-armed/blob/main/OCI.md");
			}
			break;
		}

		case "version": {
			if (positional[1] === "all") {
				const versions = await resolveAllVersions();
				for (const v of versions) {
					console.log(`${v.channel}: ${v.version}`);
				}
			} else {
				const version = await resolveVersion(channel);
				console.log(version);
			}
			break;
		}

		case "convert": {
			const version = await resolveVersion(channel);
			const outputIdx = args.indexOf("--output");
			const cacheIdx = args.indexOf("--cache");
			const outputDir = outputIdx >= 0 ? args[outputIdx + 1] : "Machines";
			const cacheDir = cacheIdx >= 0 ? args[cacheIdx + 1] : ".cache";

			const result = await convertImage({
				version,
				outputDir,
				cacheDir,
				arch,
			});
			console.log(`Done: ${result.qcow2Path}`);
			break;
		}

		case "upload": {
			const version = await resolveVersion(channel);
			const { loadCredentials } = await import("./oracle/auth.ts");
			const { getNamespace, ensureBucket, uploadObject } = await import("./oracle/bucket.ts");

			const creds = loadCredentials();
			const namespace = await getNamespace(creds);
			const bucketName = process.env.OCI_BUCKET_NAME || "chr-images";

			await ensureBucket(creds, namespace, bucketName);

			const outputIdx = args.indexOf("--output");
			const outputDir = outputIdx >= 0 ? args[outputIdx + 1] : "Machines";
			const qcow2File = `${outputDir}/${chrImageName(version, arch)}.qcow2`;

			await uploadObject(creds, namespace, bucketName, qcow2File);
			break;
		}

		case "import": {
			const version = await resolveVersion(channel);
			const { loadCredentials } = await import("./oracle/auth.ts");
			const { getNamespace } = await import("./oracle/bucket.ts");
			const { importImage, waitForImage, setImageShapeCompatibility, removeNonArmShapes } =
				await import("./oracle/image.ts");

			const creds = loadCredentials();
			const namespace = await getNamespace(creds);
			const bucketName = process.env.OCI_BUCKET_NAME || "chr-images";
			const objectName = `${chrImageName(version, arch)}.qcow2`;

			const imageId = await importImage(creds, {
				namespace,
				bucketName,
				objectName,
				displayName: `CHR-${version}-${arch}`,
			});

			await waitForImage(creds, imageId);

			if (arch === "arm64") {
				await setImageShapeCompatibility(creds, imageId);
				await removeNonArmShapes(creds, imageId);
			} else {
				await setImageShapeCompatibility(creds, imageId, "VM.Standard.E2.1.Micro");
			}

			console.log(`Image ready: ${imageId}`);
			break;
		}

		case "setup-network": {
			const { loadCredentials } = await import("./oracle/auth.ts");
			const { setupNetwork } = await import("./oracle/network.ts");

			const creds = loadCredentials();
			const stack = await setupNetwork(creds);

			console.log("\nNetwork stack ready:");
			console.log(`  VCN:    ${stack.vcnId}`);
			console.log(`  Subnet: ${stack.subnetId}`);
			break;
		}

		case "teardown-network": {
			const { loadCredentials } = await import("./oracle/auth.ts");
			const { listVcns } = await import("./oracle/network.ts");
			const { listSubnets } = await import("./oracle/instance.ts");

			const creds = loadCredentials();
			const vcns = await listVcns(creds);
			const chrVcn = vcns.find(
				(v) => v.displayName === "chr-vcn" && v.lifecycleState === "AVAILABLE",
			);

			if (!chrVcn) {
				console.log("No chr-vcn found to tear down");
				break;
			}

			// Find IGW
			const { ociRequest: req } = await import("./oracle/auth.ts");
			const igwResp = await req(
				"GET",
				"iaas",
				`/20160918/internetGateways?compartmentId=${encodeURIComponent(creds.compartmentId)}&vcnId=${encodeURIComponent(chrVcn.id)}`,
				creds,
			);
			const igws = igwResp.ok ? ((await igwResp.json()) as Array<{ id: string }>) : [];

			const subs = await listSubnets(creds);
			const chrSub = subs.find((s) => s.vcnId === chrVcn.id);

			const { teardownNetwork } = await import("./oracle/network.ts");
			await teardownNetwork(creds, {
				vcnId: chrVcn.id,
				subnetId: chrSub?.id || "",
				internetGatewayId: igws[0]?.id || "",
				securityListId: chrVcn.defaultSecurityListId,
				routeTableId: chrVcn.defaultRouteTableId,
			});
			break;
		}

		case "launch": {
			const version = await resolveVersion(channel);
			const { loadCredentials } = await import("./oracle/auth.ts");
			const {
				listAvailabilityDomains,
				listSubnets,
				launchInstance,
				waitForInstance,
				getInstancePublicIp,
			} = await import("./oracle/instance.ts");
			const { setupNetwork } = await import("./oracle/network.ts");

			const creds = loadCredentials();

			// Get or create network
			const stack = await setupNetwork(creds);

			// Auto-discover AD
			const ads = await listAvailabilityDomains(creds);
			if (ads.length === 0) throw new Error("No availability domains found");

			// Need image ID — check env or find by name
			const imageId = process.env.CHR_IMAGE_ID;
			if (!imageId) {
				throw new Error("Set CHR_IMAGE_ID env var (from 'make import-image' output)");
			}

			// Select shape based on architecture
			const shape = arch === "x86" ? "VM.Standard.E2.1.Micro" : "VM.Standard.A1.Flex";
			const launchOpts =
				arch === "x86"
					? {
							imageId,
							displayName: `chr-${version}-x86`,
							availabilityDomain: ads[0].name,
							subnetId: stack.subnetId,
							shape,
						}
					: {
							imageId,
							displayName: `chr-${version}`,
							availabilityDomain: ads[0].name,
							subnetId: stack.subnetId,
							shape,
							ocpus: 1,
							memoryInGBs: 1,
						};

			const instanceId = await launchInstance(creds, launchOpts);

			const instance = await waitForInstance(creds, instanceId);
			const publicIp = await getInstancePublicIp(creds, instanceId);

			console.log(`\nInstance running: ${instance.id}`);
			if (publicIp) {
				console.log(`Public IP: ${publicIp}`);
				console.log(`SSH: ssh admin@${publicIp}`);
				console.log(`WebFig: https://${publicIp}`);
				console.log(`WinBox: ${publicIp}:8291`);
			}
			break;
		}

		case "provision": {
			const { loadCredentials } = await import("./oracle/auth.ts");
			const { provisionInstance } = await import("./provision.ts");
			const { setupNetwork } = await import("./oracle/network.ts");

			const creds = loadCredentials();
			const instanceId = process.env.CHR_INSTANCE_ID;
			if (!instanceId) {
				throw new Error("Set CHR_INSTANCE_ID env var");
			}

			// Find the security list from the network stack
			const stack = await setupNetwork(creds);

			const portsArg = flags.find((a) => a.startsWith("--ports="));
			const ports = portsArg ? portsArg.replace("--ports=", "").split(",") : ["ssh"];

			const userArg = flags.find((a) => a.startsWith("--user="));
			const username = userArg ? userArg.replace("--user=", "") : undefined;

			const cleanupOnFailure = flags.includes("--cleanup-on-failure");

			const result = await provisionInstance(creds, {
				instanceId,
				securityListId: stack.securityListId,
				username,
				openPorts: ports,
				cleanupOnFailure,
			});

			console.log(`\nSSH: ssh ${result.username}@<public-ip>`);
			break;
		}

		case "open-ports": {
			const { loadCredentials } = await import("./oracle/auth.ts");
			const { setupNetwork, setOpenRules } = await import("./oracle/network.ts");

			const creds = loadCredentials();
			const stack = await setupNetwork(creds);

			const portsArg = flags.find((a) => a.startsWith("--ports="));
			const ports = portsArg
				? portsArg.replace("--ports=", "").split(",")
				: ["ssh", "webfig", "api"];

			await setOpenRules(creds, stack.securityListId, ports);
			break;
		}

		case "close-ports": {
			const { loadCredentials } = await import("./oracle/auth.ts");
			const { setupNetwork, setLockedDownRules } = await import("./oracle/network.ts");

			const creds = loadCredentials();
			const stack = await setupNetwork(creds);

			await setLockedDownRules(creds, stack.securityListId);
			break;
		}

		case "terminate": {
			const { loadCredentials } = await import("./oracle/auth.ts");
			const { terminateInstance } = await import("./oracle/instance.ts");

			const creds = loadCredentials();
			const instanceId = process.env.CHR_INSTANCE_ID || positional[1];
			if (!instanceId) {
				throw new Error("Set CHR_INSTANCE_ID env var or pass instance OCID as argument");
			}
			await terminateInstance(creds, instanceId);
			console.log("Instance termination initiated");
			break;
		}

		case "ssh": {
			const { loadCredentials, getOciKeyPath } = await import("./oracle/auth.ts");
			const { getInstancePublicIp } = await import("./oracle/instance.ts");
			const { findDefaultSshPublicKey } = await import("./oracle/console.ts");

			const creds = loadCredentials();
			const instanceId = process.env.CHR_INSTANCE_ID || positional[1];
			if (!instanceId) {
				throw new Error("Set CHR_INSTANCE_ID env var or pass instance OCID as argument");
			}

			const publicIp = await getInstancePublicIp(creds, instanceId);
			if (!publicIp) throw new Error("Instance has no public IP");

			const userArg = flags.find((a) => a.startsWith("--user="));
			const user = userArg ? userArg.replace("--user=", "") : "chr";

			// Find SSH key: prefer ~/.ssh keys, fall back to OCI API key
			const keyPathArg = flags.find((a) => a.startsWith("--key="));
			let keyPath = keyPathArg?.replace("--key=", "");
			if (!keyPath) {
				// Check ~/.ssh first, then OCI key
				const { existsSync } = await import("node:fs");
				const { join } = await import("node:path");
				const home = process.env.HOME || "";
				for (const name of ["id_ed25519", "id_rsa", "id_ecdsa"]) {
					const p = join(home, ".ssh", name);
					if (existsSync(p)) {
						keyPath = p;
						break;
					}
				}
				if (!keyPath) keyPath = getOciKeyPath() || undefined;
			}

			const sshArgs = [
				"ssh",
				...(keyPath ? ["-i", keyPath] : []),
				"-o",
				"StrictHostKeyChecking=no",
				"-o",
				"UserKnownHostsFile=/dev/null",
				`${user}@${publicIp}`,
			];

			console.log(`Connecting: ${sshArgs.join(" ")}`);
			const proc = Bun.spawn(sshArgs, {
				stdin: "inherit",
				stdout: "inherit",
				stderr: "inherit",
			});
			const exitCode = await proc.exited;
			process.exit(exitCode);
		}
	}
}

main().catch((err) => {
	const msg = err instanceof Error ? err.message : String(err);

	// User-friendly hints for common OCI errors
	if (msg.includes("NotAuthenticated") || msg.includes("401")) {
		console.error("✗ OCI authentication failed.");
		console.error("  Check ~/.oci/config — ensure key_file points to your private key");
		console.error("  and the public key is uploaded to your OCI user's API Keys.");
	} else if (msg.includes("NotAuthorized") || msg.includes("403")) {
		console.error("✗ OCI authorization denied.");
		console.error("  Your user may lack the required IAM policy. Check tenancy policies.");
	} else if (msg.includes("Out of host capacity") || msg.includes("out of capacity")) {
		console.error("✗ No compute capacity available for this shape/region.");
		console.error("  Try a different availability domain, region, or retry later.");
		console.error("  ARM64 A1.Flex is heavily oversubscribed on free tier.");
	} else if (msg.includes("LimitExceeded")) {
		console.error("✗ OCI service limit exceeded.");
		console.error("  Free tier allows 2 x86 micro or 4 ARM64 OCPUs. Check running instances.");
	} else if (msg.includes("ENOENT") && msg.includes(".oci")) {
		console.error("✗ OCI config file not found.");
		console.error("  Run `oci setup config` to create ~/.oci/config");
	} else {
		console.error(`✗ ${msg}`);
	}

	if (process.env.DEBUG) {
		console.error("\nFull error:", err);
	}
	process.exit(1);
});
