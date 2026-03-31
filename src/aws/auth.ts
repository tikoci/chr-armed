/**
 * AWS credential loading and SDK client factories.
 *
 * Uses the standard AWS credential chain:
 * 1. Environment variables (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY)
 * 2. Shared credentials file (~/.aws/credentials)
 * 3. AWS config file (~/.aws/config)
 *
 * Region resolution: --region flag → AWS_REGION env → ~/.aws/config → us-east-1
 */

import { EC2Client } from "@aws-sdk/client-ec2";
import { S3Client } from "@aws-sdk/client-s3";
import { EC2InstanceConnectClient } from "@aws-sdk/client-ec2-instance-connect";
import { IAMClient } from "@aws-sdk/client-iam";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface AwsContext {
	region: string;
	accountId?: string;
}

/** Resolve AWS region from flag, env, or config. */
export function resolveRegion(flagRegion?: string): string {
	if (flagRegion) return flagRegion;
	if (process.env.AWS_REGION) return process.env.AWS_REGION;
	if (process.env.AWS_DEFAULT_REGION) return process.env.AWS_DEFAULT_REGION;

	// Parse ~/.aws/config for region
	const configPath = join(process.env.HOME || "", ".aws", "config");
	if (existsSync(configPath)) {
		const text = readFileSync(configPath, "utf-8");
		const match = text.match(/region\s*=\s*(\S+)/);
		if (match) return match[1];
	}

	return "us-east-1";
}

/** Verify AWS credentials are configured and working. */
export async function verifyCredentials(region: string): Promise<AwsContext> {
	const { STSClient, GetCallerIdentityCommand } = await import("@aws-sdk/client-sts");
	const sts = new STSClient({ region });
	try {
		const identity = await sts.send(new GetCallerIdentityCommand({}));
		return {
			region,
			accountId: identity.Account,
		};
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new Error(
			`AWS authentication failed: ${msg}\n` +
				"  Configure credentials: aws configure\n" +
				"  Or set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY environment variables",
		);
	}
}

/** Create an EC2 client. */
export function createEC2Client(region: string): EC2Client {
	return new EC2Client({ region });
}

/** Create an S3 client. */
export function createS3Client(region: string): S3Client {
	return new S3Client({ region });
}

/** Create an EC2 Instance Connect client. */
export function createEC2ICClient(region: string): EC2InstanceConnectClient {
	return new EC2InstanceConnectClient({ region });
}

/** Create an IAM client (always us-east-1 — IAM is global). */
export function createIAMClient(): IAMClient {
	return new IAMClient({ region: "us-east-1" });
}
