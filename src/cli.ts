#!/usr/bin/env bun
/**
 * chr-armed CLI — Deploy MikroTik RouterOS CHR on Oracle Cloud and AWS.
 *
 * Usage:
 *   chr-armed <command> [channel] [options]
 *   bunx chr-armed <command> [channel] [options]
 *
 * Quick start (OCI):
 *   chr-armed convert stable --arch=arm64
 *   chr-armed upload stable --arch=arm64
 *   chr-armed import stable --arch=arm64
 *   chr-armed setup-network
 *   chr-armed launch stable --arch=arm64
 *   chr-armed provision --ports=ssh,webfig,api
 *   chr-armed ssh
 *
 * Quick start (AWS):
 *   chr-armed convert stable --arch=arm64 --provider=aws
 *   chr-armed upload stable --arch=arm64 --provider=aws
 *   chr-armed import stable --arch=arm64 --provider=aws
 *   chr-armed setup-network --provider=aws
 *   chr-armed launch stable --arch=arm64 --provider=aws
 *   chr-armed provision --ports=ssh,webfig,api --provider=aws
 *   chr-armed ssh --provider=aws
 *
 * Run 'chr-armed help' for full command reference.
 * Run 'chr-armed docs' to view setup guides.
 */

import { convertImage } from "./convert.ts";
import {
	type Arch,
	type Channel,
	chrImageName,
	resolveAllVersions,
	resolveVersion,
} from "./versions.ts";

type Provider = "oci" | "aws";

const commands = [
	"help",
	"docs",
	"version",
	"convert",
	"upload",
	"import",
	"setup-network",
	"setup-aws",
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
	console.log(`chr-armed — Deploy MikroTik RouterOS CHR on Oracle Cloud and AWS

Usage: chr-armed <command> [channel] [options]

Commands:
  help                Show this help message
  docs [oci|aws]      Show setup guide (OCI.md or AWS.md)

  Image Pipeline:
    version <channel>       Show latest CHR version (stable, long-term, testing, development)
    convert <channel>       Download and convert CHR image
    upload <channel>        Upload image to cloud storage (S3 or Object Storage)
    import <channel>        Import image into cloud compute (AMI or Custom Image)

  Infrastructure:
    setup-network           Create network resources (security group or VCN)
    setup-aws               One-time AWS setup (vmimport role + serial console)
    teardown-network        Delete chr-armed network resources
    launch <channel>        Launch a CHR instance
    provision               Configure RouterOS via serial console (first-boot)
    open-ports              Open firewall ports
    close-ports             Lock down firewall (egress only)

  Instance:
    terminate [id]          Terminate a running instance
    ssh [id]                SSH into a running instance

Options:
  --provider=oci|aws        Cloud provider (default: oci)
  --arch=arm64|x86          Architecture (default: arm64)
  --ports=ssh,webfig,api    Port presets to open (provision/open-ports)
  --user=<name>             Username to create (provision) or connect as (ssh)
  --cleanup-on-failure      Terminate instance if provisioning fails
  --key=<path>              SSH private key path (ssh command)
  --output <dir>            Output directory (convert/upload, default: Machines)
  --cache <dir>             Cache directory (convert, default: .cache)
  --region=<region>         Override cloud region

Environment (OCI):
  CHR_IMAGE_ID              OCI image OCID (required for launch)
  CHR_INSTANCE_ID           OCI instance OCID (required for provision, optional for ssh/terminate)

Environment (AWS):
  CHR_AMI_ID                AWS AMI ID (required for launch)
  CHR_INSTANCE_ID           AWS instance ID (required for provision, optional for ssh/terminate)

Prerequisites:
  OCI: Bun + qemu-img + ~/.oci/config (run: oci setup config)
  AWS: Bun + ~/.aws/credentials (run: aws configure)

Full setup guide: chr-armed docs oci  (or see OCI.md / AWS.md)`);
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

	// Parse --provider flag (default: oci)
	const providerArg = flags.find((a) => a.startsWith("--provider="));
	const provider: Provider = providerArg?.replace("--provider=", "") === "aws" ? "aws" : "oci";

	// Commands that don't require a channel argument
	const noChannelCommands: Command[] = [
		"help",
		"docs",
		"setup-network",
		"setup-aws",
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

	// Parse --region flag (override cloud region)
	const regionArg = flags.find((a) => a.startsWith("--region="));
	const regionOverride = regionArg?.replace("--region=", "");

	switch (command) {
		case "help":
			usage();
			break;

		case "docs": {
			const { existsSync, readFileSync } = await import("node:fs");
			const { join, dirname } = await import("node:path");

			// Determine which doc to show: positional arg or provider flag
			const docArg = positional[1] || provider;
			const docFile = docArg === "aws" ? "AWS.md" : "OCI.md";

			const candidates = [join(dirname(import.meta.dir), docFile), join(process.cwd(), docFile)];
			const docPath = candidates.find((p) => existsSync(p));

			if (docPath) {
				const content = readFileSync(docPath, "utf-8");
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
				console.log(`${docFile} not found locally.`);
				console.log(`View online: https://github.com/tikoci/chr-armed/blob/main/${docFile}`);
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

			const format = provider === "aws" ? "raw" : "qcow2";
			// AWS ARM64 needs extra-nic.npk injected for ENA (network adapter) support.
			// --inject-extra-nic can also be set explicitly; --no-inject-extra-nic skips it.
			const injectExtraNic = flags.includes("--inject-extra-nic")
				|| (!flags.includes("--no-inject-extra-nic") && provider === "aws" && arch === "arm64");
			const result = await convertImage({
				version,
				outputDir,
				cacheDir,
				arch,
				format,
				injectExtraNic,
			});
			console.log(`Done: ${result.qcow2Path}`);
			break;
		}

		case "upload": {
			const version = await resolveVersion(channel);
			const outputIdx = args.indexOf("--output");
			const outputDir = outputIdx >= 0 ? args[outputIdx + 1] : "Machines";

			if (provider === "aws") {
				const { resolveRegion, createS3Client } = await import("./aws/auth.ts");
				const { bucketName, ensureBucket, uploadObject } = await import("./aws/s3.ts");

				const region = regionOverride || resolveRegion();
				const s3 = createS3Client(region);

				const bucket = bucketName(region);
				await ensureBucket(s3, bucket, region);
				const rawFile = `${outputDir}/${chrImageName(version, arch)}.img`;
				const key = await uploadObject(s3, bucket, rawFile);
				console.log(`Uploaded: s3://${bucket}/${key}`);
			} else {
				const { loadCredentials } = await import("./oracle/auth.ts");
				const { getNamespace, ensureBucket, uploadObject } = await import("./oracle/bucket.ts");

				const creds = loadCredentials();
				const namespace = await getNamespace(creds);
				const bucketName = process.env.OCI_BUCKET_NAME || "chr-images";

				await ensureBucket(creds, namespace, bucketName);

				const qcow2File = `${outputDir}/${chrImageName(version, arch)}.qcow2`;
				await uploadObject(creds, namespace, bucketName, qcow2File);
			}
			break;
		}

		case "import": {
			const version = await resolveVersion(channel);

			if (provider === "aws") {
				const { resolveRegion, createEC2Client, createS3Client } = await import("./aws/auth.ts");
				const { bucketName } = await import("./aws/s3.ts");
				const { importSnapshot, waitForImportSnapshot, registerImage } = await import("./aws/image.ts");

				const region = regionOverride || resolveRegion();
				const ec2 = createEC2Client(region);
				const bucket = bucketName(region);
				const objectKey = `chr-${version}-${arch}.img`;
				const awsArch = arch === "arm64" ? "arm64" : "x86_64" as const;

				console.log("Importing snapshot from S3...");
				const taskId = await importSnapshot(ec2, {
					bucket,
					objectKey,
					description: `CHR ${version} ${arch}`,
					arch: awsArch,
				});
				const snapshotId = await waitForImportSnapshot(ec2, taskId);

				console.log("Registering AMI...");
				const amiId = await registerImage(ec2, snapshotId, {
					name: `CHR-${version}-${arch}`,
					description: `MikroTik CHR ${version} ${arch}`,
					arch: awsArch,
				});

				console.log(`AMI ready: ${amiId}`);
				console.log(`Export: CHR_AMI_ID=${amiId}`);
			} else {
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
			}
			break;
		}

		case "setup-aws": {
			const { resolveRegion, createEC2Client, createIAMClient } = await import("./aws/auth.ts");
			const { bucketName } = await import("./aws/s3.ts");
			const { ensureVmimportRole, enableSerialConsole } = await import("./aws/setup.ts");

			const region = regionOverride || resolveRegion();
			const ec2 = createEC2Client(region);
			const iam = createIAMClient();
			const bucket = bucketName(region);

			console.log("Setting up AWS for CHR image import...");
			await ensureVmimportRole(iam, bucket);
			await enableSerialConsole(ec2);
			console.log("AWS setup complete.");
			break;
		}

		case "setup-network": {
			if (provider === "aws") {
				const { resolveRegion, createEC2Client } = await import("./aws/auth.ts");
				const { getDefaultVpcId, ensureSecurityGroup } = await import("./aws/network.ts");

				const region = regionOverride || resolveRegion();
				const ec2 = createEC2Client(region);

				const vpcId = await getDefaultVpcId(ec2);
				const sgId = await ensureSecurityGroup(ec2, vpcId);

				console.log("\nNetwork ready:");
				console.log(`  VPC:             ${vpcId} (default)`);
				console.log(`  Security Group:  ${sgId}`);
			} else {
				const { loadCredentials } = await import("./oracle/auth.ts");
				const { setupNetwork } = await import("./oracle/network.ts");

				const creds = loadCredentials();
				const stack = await setupNetwork(creds);

				console.log("\nNetwork stack ready:");
				console.log(`  VCN:    ${stack.vcnId}`);
				console.log(`  Subnet: ${stack.subnetId}`);
			}
			break;
		}

		case "teardown-network": {
			if (provider === "aws") {
				const { resolveRegion, createEC2Client } = await import("./aws/auth.ts");
				const { getDefaultVpcId, ensureSecurityGroup, deleteSecurityGroup } = await import("./aws/network.ts");

				const region = regionOverride || resolveRegion();
				const ec2 = createEC2Client(region);

				// Find existing SG before deleting
				const vpcId = await getDefaultVpcId(ec2);
				const sgId = await ensureSecurityGroup(ec2, vpcId);
				await deleteSecurityGroup(ec2, sgId);
				console.log("Security group deleted.");
			} else {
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
			}
			break;
		}

		case "launch": {
			const version = await resolveVersion(channel);

			if (provider === "aws") {
				if (arch === "arm64") {
					console.log("⚠️  WARNING: ARM64 CHR on AWS boots but has NO NETWORK.");
					console.log("   The ARM64 kernel lacks the ENA driver required by Graviton.");
					console.log("   Use --arch=x86 for AWS, or OCI for ARM64. See AWS.md.\n");
				}
				const { resolveRegion, createEC2Client } = await import("./aws/auth.ts");
				const { getDefaultVpcId, ensureSecurityGroup } = await import("./aws/network.ts");
				const { launchInstance, waitForInstance, getInstancePublicIp, instanceTypeForArch } = await import("./aws/instance.ts");

				const region = regionOverride || resolveRegion();
				const ec2 = createEC2Client(region);

				const amiId = process.env.CHR_AMI_ID;
				if (!amiId) {
					throw new Error("Set CHR_AMI_ID env var (from 'chr-armed import' output)");
				}

				const vpcId = await getDefaultVpcId(ec2);
				const sgId = await ensureSecurityGroup(ec2, vpcId);

				console.log(`Launching ${arch} CHR instance...`);
				const instanceId = await launchInstance(ec2, {
					imageId: amiId,
					instanceType: instanceTypeForArch(arch),
					securityGroupId: sgId,
					displayName: `chr-${version}-${arch}`,
				});

				await waitForInstance(ec2, instanceId);
				const publicIp = await getInstancePublicIp(ec2, instanceId);

				console.log(`\nInstance running: ${instanceId}`);
				if (publicIp) {
					console.log(`Public IP: ${publicIp}`);
				}
				console.log(`Export: CHR_INSTANCE_ID=${instanceId}`);
			} else {
				const { loadCredentials } = await import("./oracle/auth.ts");
				const {
					listAvailabilityDomains,
					launchInstance,
					waitForInstance,
					getInstancePublicIp,
				} = await import("./oracle/instance.ts");
				const { setupNetwork } = await import("./oracle/network.ts");

				const creds = loadCredentials();
				const stack = await setupNetwork(creds);

				const ads = await listAvailabilityDomains(creds);
				if (ads.length === 0) throw new Error("No availability domains found");

				const imageId = process.env.CHR_IMAGE_ID;
				if (!imageId) {
					throw new Error("Set CHR_IMAGE_ID env var (from 'chr-armed import' output)");
				}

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
			}
			break;
		}

		case "provision": {
			const instanceId = process.env.CHR_INSTANCE_ID;
			if (!instanceId) {
				throw new Error("Set CHR_INSTANCE_ID env var");
			}

			const portsArg = flags.find((a) => a.startsWith("--ports="));
			const ports = portsArg ? portsArg.replace("--ports=", "").split(",") : ["ssh"];

			const userArg = flags.find((a) => a.startsWith("--user="));
			const username = userArg ? userArg.replace("--user=", "") : undefined;

			const cleanupOnFailure = flags.includes("--cleanup-on-failure");

			if (provider === "aws") {
				const { randomBytes } = await import("node:crypto");
				const { resolveRegion, createEC2Client, createEC2ICClient } = await import("./aws/auth.ts");
				const { sendConsoleCommands, findDefaultSshKey, findDefaultSshPublicKey } = await import("./aws/console.ts");
				const { openPorts, ensureSecurityGroup, getDefaultVpcId } = await import("./aws/network.ts");
				const { ensureRunning } = await import("./aws/instance.ts");

				const region = regionOverride || resolveRegion();
				const ec2 = createEC2Client(region);
				const ec2ic = createEC2ICClient(region);

				// Ensure instance is running (start it if stopped — CHR may stop after first boot)
				await ensureRunning(ec2, instanceId);

				const user = username || "chr";
				const password = randomBytes(16).toString("base64url").slice(0, 20);

				// Find SSH key for console connection + RouterOS user setup
				const sshKeyPath = findDefaultSshKey() || undefined;
				const sshPubKey = findDefaultSshPublicKey();
				if (!sshPubKey || !sshKeyPath) {
					throw new Error("No SSH key found. Need ~/.ssh/id_* for serial console");
				}

				// Build RouterOS provisioning commands (same pattern as OCI provision.ts)
				// Use inline /user ssh-keys add (not import) — works over serial console
				const rscCommands = [
					`/user add name=${user} password="${password}" group=full`,
					...(sshPubKey ? [`/user ssh-keys add user=${user} key="${sshPubKey}"`] : []),
					"/user set [find name=admin] disabled=yes",
					"/ip service set www disabled=yes",
					"/ip service set api disabled=no",
					"/ip service set ssh disabled=no",
				];

				// Send commands via serial console (pushes SSH key + connects + interacts)
				// adminPassword is used for the first-boot password change prompt
				await sendConsoleCommands(instanceId, region, rscCommands, {
					sshKeyPath,
					adminPassword: password,
					firstBoot: true,
					sshPublicKey: sshPubKey,
					ec2ic,
				});

				// Open ports
				const vpcId = await getDefaultVpcId(ec2);
				const sgId = await ensureSecurityGroup(ec2, vpcId);
				await openPorts(ec2, sgId, ports);

				console.log(`\nProvisioned: user=${user}, password=${password}`);
				console.log(`SSH key added: ${!!sshPubKey}`);
			} else {
				const { loadCredentials } = await import("./oracle/auth.ts");
				const { provisionInstance } = await import("./provision.ts");
				const { setupNetwork } = await import("./oracle/network.ts");

				const creds = loadCredentials();
				const stack = await setupNetwork(creds);

				const result = await provisionInstance(creds, {
					instanceId,
					securityListId: stack.securityListId,
					username,
					openPorts: ports,
					cleanupOnFailure,
				});

				console.log(`\nSSH: ssh ${result.username}@<public-ip>`);
			}
			break;
		}

		case "open-ports": {
			const portsArg = flags.find((a) => a.startsWith("--ports="));
			const ports = portsArg
				? portsArg.replace("--ports=", "").split(",")
				: ["ssh", "webfig", "api"];

			if (provider === "aws") {
				const { resolveRegion, createEC2Client } = await import("./aws/auth.ts");
				const { openPorts, ensureSecurityGroup, getDefaultVpcId } = await import("./aws/network.ts");

				const region = regionOverride || resolveRegion();
				const ec2 = createEC2Client(region);

				const vpcId = await getDefaultVpcId(ec2);
				const sgId = await ensureSecurityGroup(ec2, vpcId);
				await openPorts(ec2, sgId, ports);
			} else {
				const { loadCredentials } = await import("./oracle/auth.ts");
				const { setupNetwork, setOpenRules } = await import("./oracle/network.ts");

				const creds = loadCredentials();
				const stack = await setupNetwork(creds);
				await setOpenRules(creds, stack.securityListId, ports);
			}
			break;
		}

		case "close-ports": {
			if (provider === "aws") {
				const { resolveRegion, createEC2Client } = await import("./aws/auth.ts");
				const { lockDownSecurityGroup, ensureSecurityGroup, getDefaultVpcId } = await import("./aws/network.ts");

				const region = regionOverride || resolveRegion();
				const ec2 = createEC2Client(region);

				const vpcId = await getDefaultVpcId(ec2);
				const sgId = await ensureSecurityGroup(ec2, vpcId);
				await lockDownSecurityGroup(ec2, sgId);
			} else {
				const { loadCredentials } = await import("./oracle/auth.ts");
				const { setupNetwork, setLockedDownRules } = await import("./oracle/network.ts");

				const creds = loadCredentials();
				const stack = await setupNetwork(creds);
				await setLockedDownRules(creds, stack.securityListId);
			}
			break;
		}

		case "terminate": {
			const instanceId = process.env.CHR_INSTANCE_ID || positional[1];
			if (!instanceId) {
				throw new Error("Set CHR_INSTANCE_ID env var or pass instance ID as argument");
			}

			if (provider === "aws") {
				const { resolveRegion, createEC2Client } = await import("./aws/auth.ts");
				const { terminateInstance } = await import("./aws/instance.ts");

				const region = regionOverride || resolveRegion();
				const ec2 = createEC2Client(region);
				await terminateInstance(ec2, instanceId);
			} else {
				const { loadCredentials } = await import("./oracle/auth.ts");
				const { terminateInstance } = await import("./oracle/instance.ts");

				const creds = loadCredentials();
				await terminateInstance(creds, instanceId);
			}
			console.log("Instance termination initiated");
			break;
		}

		case "ssh": {
			const instanceId = process.env.CHR_INSTANCE_ID || positional[1];
			if (!instanceId) {
				throw new Error("Set CHR_INSTANCE_ID env var or pass instance ID as argument");
			}

			const userArg = flags.find((a) => a.startsWith("--user="));
			const user = userArg ? userArg.replace("--user=", "") : "chr";

			const keyPathArg = flags.find((a) => a.startsWith("--key="));
			let keyPath = keyPathArg?.replace("--key=", "");

			if (provider === "aws") {
				const { resolveRegion, createEC2Client } = await import("./aws/auth.ts");
				const { getInstancePublicIp } = await import("./aws/instance.ts");
				const { findDefaultSshKey } = await import("./aws/console.ts");

				const region = regionOverride || resolveRegion();
				const ec2 = createEC2Client(region);
				const publicIp = await getInstancePublicIp(ec2, instanceId);
				if (!publicIp) throw new Error("Instance has no public IP");

				if (!keyPath) {
					keyPath = findDefaultSshKey() ?? undefined;
				}

				const sshArgs = [
					"ssh",
					...(keyPath ? ["-i", keyPath] : []),
					"-o", "StrictHostKeyChecking=no",
					"-o", "UserKnownHostsFile=/dev/null",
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
			} else {
				const { loadCredentials, getOciKeyPath } = await import("./oracle/auth.ts");
				const { getInstancePublicIp } = await import("./oracle/instance.ts");

				const creds = loadCredentials();
				const publicIp = await getInstancePublicIp(creds, instanceId);
				if (!publicIp) throw new Error("Instance has no public IP");

				if (!keyPath) {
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
					"-o", "StrictHostKeyChecking=no",
					"-o", "UserKnownHostsFile=/dev/null",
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
}

main().catch((err) => {
	const msg = err instanceof Error ? err.message : String(err);

	// User-friendly hints for common errors
	if (msg.includes("NotAuthenticated") || msg.includes("401")) {
		console.error("✗ OCI authentication failed.");
		console.error("  Check ~/.oci/config — ensure key_file points to your private key");
		console.error("  and the public key is uploaded to your OCI user's API Keys.");
	} else if (msg.includes("NotAuthorized") || msg.includes("403")) {
		console.error("✗ Authorization denied.");
		console.error("  Check your IAM policies (OCI) or IAM permissions (AWS).");
	} else if (msg.includes("Out of host capacity") || msg.includes("out of capacity")) {
		console.error("✗ No compute capacity available for this shape/region.");
		console.error("  Try a different availability domain, region, or retry later.");
		console.error("  ARM64 A1.Flex is heavily oversubscribed on free tier.");
	} else if (msg.includes("LimitExceeded")) {
		console.error("✗ Service limit exceeded.");
		console.error("  Check running instances in your cloud console.");
	} else if (msg.includes("ENOENT") && msg.includes(".oci")) {
		console.error("✗ OCI config file not found.");
		console.error("  Run `oci setup config` to create ~/.oci/config");
	} else if (msg.includes("Could not load credentials") || msg.includes("CredentialsProviderError")) {
		console.error("✗ AWS credentials not found.");
		console.error("  Run `aws configure` to set up ~/.aws/credentials");
	} else if (msg.includes("UnauthorizedOperation") || msg.includes("AccessDenied")) {
		console.error("✗ AWS access denied.");
		console.error("  Check IAM user permissions for EC2, S3, and IAM.");
	} else {
		console.error(`✗ ${msg}`);
	}

	if (process.env.DEBUG) {
		console.error("\nFull error:", err);
	}
	process.exit(1);
});
