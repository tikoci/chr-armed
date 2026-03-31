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
			console.error("✗ IAM user lacks permission to create roles (expected — this is a root/admin task).");
			console.error("  Have your account admin create the vmimport role. See AWS.md → Root Setup.");
			console.error("  Or run these commands as root/admin:\n");
			console.error(`  aws iam create-role --role-name vmimport \\`);
			console.error(`    --assume-role-policy-document '${VMIMPORT_TRUST_POLICY}'`);
			console.error(`  aws iam put-role-policy --role-name vmimport --policy-name vmimport \\`);
			console.error(`    --policy-document '${vmimportRolePolicy(bucketName)}'`);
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
	} else {
		console.log("Enabling EC2 serial console access...");
		await ec2.send(new EnableSerialConsoleAccessCommand({}));
		console.log("✓ EC2 serial console access enabled");
	}

	// Warn about ec2-instance-connect IAM permission (separate from ec2:*)
	console.log(
		"\nℹ Serial console provisioning requires ec2-instance-connect:SendSerialConsoleSSHPublicKey.\n" +
		"  This is NOT covered by AmazonEC2FullAccess (different IAM namespace).\n" +
		"  If provisioning fails with AccessDenied, add this inline policy to your IAM user/group:\n" +
		'  { "Action": ["ec2-instance-connect:SendSSHPublicKey",\n' +
		'               "ec2-instance-connect:SendSerialConsoleSSHPublicKey"],\n' +
		'    "Effect": "Allow", "Resource": "arn:aws:ec2:*:*:instance/*" }\n' +
		"  See AWS.md → Root Setup for details.",
	);
}
