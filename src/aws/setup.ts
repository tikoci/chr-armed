/**
 * AWS one-time setup — vmimport role and serial console access.
 *
 * These operations only need to be run once per AWS account:
 * 1. vmimport IAM role — required by EC2 ImportSnapshot
 * 2. Serial console access — must be enabled at account level
 */

import {
	CreateRoleCommand,
	GetRoleCommand,
	PutRolePolicyCommand,
} from "@aws-sdk/client-iam";
import type { IAMClient } from "@aws-sdk/client-iam";
import {
	EnableSerialConsoleAccessCommand,
	GetSerialConsoleAccessStatusCommand,
} from "@aws-sdk/client-ec2";
import type { EC2Client } from "@aws-sdk/client-ec2";

const VMIMPORT_ROLE_NAME = "vmimport";

const VMIMPORT_TRUST_POLICY = JSON.stringify({
	Version: "2012-10-17",
	Statement: [
		{
			Effect: "Allow",
			Principal: { Service: "vmie.amazonaws.com" },
			Action: "sts:AssumeRole",
			Condition: {
				StringEquals: {
					"sts:ExternalId": "vmimport",
				},
			},
		},
	],
});

/** Generate the vmimport role policy for the given S3 bucket. */
function vmimportRolePolicy(bucketName: string): string {
	return JSON.stringify({
		Version: "2012-10-17",
		Statement: [
			{
				Effect: "Allow",
				Action: [
					"s3:GetBucketLocation",
					"s3:GetObject",
					"s3:ListBucket",
				],
				Resource: [
					`arn:aws:s3:::${bucketName}`,
					`arn:aws:s3:::${bucketName}/*`,
				],
			},
			{
				Effect: "Allow",
				Action: [
					"ec2:ModifySnapshotAttribute",
					"ec2:CopySnapshot",
					"ec2:RegisterImage",
					"ec2:Describe*",
				],
				Resource: "*",
			},
		],
	});
}

/** Ensure the vmimport IAM role exists. Creates it if missing. */
export async function ensureVmimportRole(
	iam: IAMClient,
	bucketName: string,
): Promise<void> {
	// Check if role exists
	try {
		await iam.send(new GetRoleCommand({ RoleName: VMIMPORT_ROLE_NAME }));
		console.log(`✓ vmimport IAM role exists`);
		// Update the policy in case the bucket changed
		await iam.send(
			new PutRolePolicyCommand({
				RoleName: VMIMPORT_ROLE_NAME,
				PolicyName: "vmimport",
				PolicyDocument: vmimportRolePolicy(bucketName),
			}),
		);
		console.log("  Updated role policy for bucket:", bucketName);
		return;
	} catch (err: unknown) {
		const errName = (err as { name?: string }).name;
		if (errName !== "NoSuchEntity" && errName !== "NoSuchEntityException") throw err;
	}

	console.log("Creating vmimport IAM role...");
	try {
		await iam.send(
			new CreateRoleCommand({
				RoleName: VMIMPORT_ROLE_NAME,
				AssumeRolePolicyDocument: VMIMPORT_TRUST_POLICY,
			}),
		);
	} catch (err: unknown) {
		const errName = (err as { name?: string }).name;
		if (errName === "AccessDenied" || errName === "AccessDeniedException" ||
			(err as { message?: string }).message?.includes("not authorized")) {
			console.error("✗ IAM user lacks permission to create roles.");
			console.error("  The vmimport role must be created by an account admin (root or IAM admin).");
			console.error("  See: https://docs.aws.amazon.com/vm-import/latest/userguide/required-permissions.html");
			console.error(`\n  Required trust policy:\n${VMIMPORT_TRUST_POLICY}`);
			console.error(`\n  Required role policy for bucket ${bucketName}:\n${vmimportRolePolicy(bucketName)}`);
			return;
		}
		throw err;
	}

	await iam.send(
		new PutRolePolicyCommand({
			RoleName: VMIMPORT_ROLE_NAME,
			PolicyName: "vmimport",
			PolicyDocument: vmimportRolePolicy(bucketName),
		}),
	);

	console.log(`✓ Created vmimport role with policy for bucket: ${bucketName}`);
}

/** Enable EC2 serial console access at the account level. */
export async function enableSerialConsole(ec2: EC2Client): Promise<void> {
	// Check current status
	const status = await ec2.send(new GetSerialConsoleAccessStatusCommand({}));
	if (status.SerialConsoleAccessEnabled) {
		console.log("✓ EC2 serial console access already enabled");
		return;
	}

	console.log("Enabling EC2 serial console access...");
	await ec2.send(new EnableSerialConsoleAccessCommand({}));
	console.log("✓ EC2 serial console access enabled");
}
