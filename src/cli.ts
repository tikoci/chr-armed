/**
 * CLI entry point — dispatches make targets to TypeScript functions.
 *
 * Usage:
 *   bun run src/cli.ts version <channel>
 *   bun run src/cli.ts convert <channel> --output <dir> --cache <dir>
 *   bun run src/cli.ts upload <channel> --output <dir>
 *   bun run src/cli.ts import <channel> --output <dir>
 *   bun run src/cli.ts launch <channel>
 */

import { parseArgs } from "node:util";
import { convertImage } from "./convert.ts";
import { type Channel, chrImageName, resolveAllVersions, resolveVersion } from "./versions.ts";

const commands = ["version", "convert", "upload", "import", "launch"] as const;
type Command = (typeof commands)[number];

function usage(): never {
	console.error("Usage: bun run src/cli.ts <command> [channel] [options]");
	console.error(`Commands: ${commands.join(", ")}`);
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
	const command = args[0] as Command;

	if (!command || !commands.includes(command)) usage();

	const channel = parseChannel(args[1]);

	switch (command) {
		case "version": {
			if (args[1] === "all") {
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
			const qcow2File = `${outputDir}/${chrImageName(version)}.qcow2`;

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
			const objectName = `${chrImageName(version)}.qcow2`;

			const imageId = await importImage(creds, {
				namespace,
				bucketName,
				objectName,
				displayName: `CHR-${version}-arm64`,
			});

			await waitForImage(creds, imageId);
			await setImageShapeCompatibility(creds, imageId);
			await removeNonArmShapes(creds, imageId);

			console.log(`Image ready: ${imageId}`);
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

			const creds = loadCredentials();

			// Auto-discover AD and subnet
			const ads = await listAvailabilityDomains(creds);
			if (ads.length === 0) throw new Error("No availability domains found");

			const subnets = await listSubnets(creds);
			if (subnets.length === 0) {
				throw new Error("No subnets found. Create a VCN with a public subnet first.");
			}

			// Would need the image ID — for now, print instructions
			console.log(`Ready to launch CHR ${version} on ${ads[0].name}`);
			console.log(`Subnet: ${subnets[0].displayName} (${subnets[0].id})`);
			console.log("Use 'bun run src/cli.ts import <channel>' first to get an image ID.");
			break;
		}
	}
}

main().catch((err) => {
	console.error(err.message || err);
	process.exit(1);
});
