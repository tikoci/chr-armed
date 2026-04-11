/**
 * AWS EC2 image import — import raw disk images as AMIs.
 *
 * Flow: Upload raw to S3 → ImportSnapshot → poll → RegisterImage (AMI)
 *
 * Requires the vmimport IAM service role (see setup.ts).
 */

import {
	DeleteSnapshotCommand,
	DeregisterImageCommand,
	DescribeImportSnapshotTasksCommand,
	type EC2Client,
	ImportSnapshotCommand,
	RegisterImageCommand,
} from "@aws-sdk/client-ec2";

export interface ImportImageOptions {
	bucket: string;
	objectKey: string;
	description: string;
	arch: "arm64" | "x86_64";
}

/** Import a raw disk image from S3 as an EBS snapshot. Returns the import task ID. */
export async function importSnapshot(ec2: EC2Client, opts: ImportImageOptions): Promise<string> {
	console.log(`Importing snapshot from s3://${opts.bucket}/${opts.objectKey} (${opts.arch})...`);

	const result = await ec2.send(
		new ImportSnapshotCommand({
			Description: opts.description,
			DiskContainer: {
				Description: opts.description,
				Format: "RAW",
				UserBucket: {
					S3Bucket: opts.bucket,
					S3Key: opts.objectKey,
				},
			},
		}),
	);

	const taskId = result.ImportTaskId;
	if (!taskId) throw new Error("ImportSnapshot returned no task ID");

	console.log(`Import task created: ${taskId}`);
	return taskId;
}

/** Wait for an import-snapshot task to complete. Returns the snapshot ID. */
export async function waitForImportSnapshot(
	ec2: EC2Client,
	taskId: string,
	timeoutMs = 600_000,
	pollIntervalMs = 10_000,
): Promise<string> {
	const start = Date.now();

	while (Date.now() - start < timeoutMs) {
		const result = await ec2.send(
			new DescribeImportSnapshotTasksCommand({
				ImportTaskIds: [taskId],
			}),
		);

		const task = result.ImportSnapshotTasks?.[0];
		if (!task) throw new Error(`Import task ${taskId} not found`);

		const detail = task.SnapshotTaskDetail;
		const status = detail?.Status;
		const progress = detail?.Progress || "0";

		if (status === "completed") {
			const snapshotId = detail?.SnapshotId;
			if (!snapshotId) throw new Error("Import completed but no snapshot ID");
			console.log(`✓ Snapshot imported: ${snapshotId}`);
			return snapshotId;
		}

		if (status === "error" || status === "deleted") {
			throw new Error(`Snapshot import failed: ${detail?.StatusMessage || status}`);
		}

		console.log(`  Import progress: ${progress}% (${status})`);
		await Bun.sleep(pollIntervalMs);
	}

	throw new Error(`Snapshot import timed out after ${timeoutMs / 1000}s`);
}

/** Register an AMI from an imported EBS snapshot. */
export async function registerImage(
	ec2: EC2Client,
	snapshotId: string,
	opts: {
		name: string;
		description: string;
		arch: "arm64" | "x86_64";
	},
): Promise<string> {
	const isArm = opts.arch === "arm64";

	console.log(`Registering AMI: ${opts.name} (${opts.arch})...`);

	const result = await ec2.send(
		new RegisterImageCommand({
			Name: opts.name,
			Description: opts.description,
			Architecture: opts.arch,
			BootMode: isArm ? "uefi" : "legacy-bios",
			RootDeviceName: "/dev/sda1",
			VirtualizationType: "hvm",
			EnaSupport: true,
			BlockDeviceMappings: [
				{
					DeviceName: "/dev/sda1",
					Ebs: {
						SnapshotId: snapshotId,
						VolumeType: "gp3",
						DeleteOnTermination: true,
					},
				},
			],
		}),
	);

	const imageId = result.ImageId;
	if (!imageId) throw new Error("RegisterImage returned no image ID");

	console.log(`✓ AMI registered: ${imageId}`);
	return imageId;
}

/** Deregister an AMI. */
export async function deregisterImage(ec2: EC2Client, imageId: string): Promise<void> {
	console.log(`Deregistering AMI: ${imageId}`);
	await ec2.send(new DeregisterImageCommand({ ImageId: imageId }));
}

export async function deleteSnapshot(ec2: EC2Client, snapshotId: string): Promise<void> {
	console.log(`Deleting snapshot: ${snapshotId}`);
	await ec2.send(new DeleteSnapshotCommand({ SnapshotId: snapshotId }));
}
