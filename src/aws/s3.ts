/**
 * AWS S3 operations for CHR image storage.
 *
 * Manages the S3 bucket used for VM Import and uploads raw disk images.
 */

import {
	type BucketLocationConstraint,
	CreateBucketCommand,
	HeadBucketCommand,
	PutObjectCommand,
	type S3Client,
} from "@aws-sdk/client-s3";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";

const DEFAULT_BUCKET_PREFIX = "chr-armed-images";

/** Generate a bucket name for the given region and account. */
export function bucketName(region: string, accountId?: string): string {
	const suffix = accountId ? accountId.slice(-6) : "default";
	return `${DEFAULT_BUCKET_PREFIX}-${region}-${suffix}`;
}

/** Ensure the S3 bucket exists, creating it if necessary. */
export async function ensureBucket(
	s3: S3Client,
	bucket: string,
	region: string,
): Promise<void> {
	try {
		await s3.send(new HeadBucketCommand({ Bucket: bucket }));
		console.log(`S3 bucket exists: ${bucket}`);
		return;
	} catch (err: unknown) {
		const code = (err as { name?: string }).name;
		if (code !== "NotFound" && code !== "NoSuchBucket" && code !== "404") {
			throw err;
		}
	}

	console.log(`Creating S3 bucket: ${bucket}`);
	// us-east-1 must NOT specify LocationConstraint
	if (region !== "us-east-1") {
		await s3.send(new CreateBucketCommand({
			Bucket: bucket,
			CreateBucketConfiguration: {
				LocationConstraint: region as BucketLocationConstraint,
			},
		}));
	} else {
		await s3.send(new CreateBucketCommand({ Bucket: bucket }));
	}
	console.log(`✓ Created bucket: ${bucket}`);
}

/** Upload a file to S3. */
export async function uploadObject(
	s3: S3Client,
	bucket: string,
	filePath: string,
	key?: string,
): Promise<string> {
	const objectKey = key || basename(filePath);
	const fileSize = statSync(filePath).size;
	const sizeMB = (fileSize / 1024 / 1024).toFixed(1);

	console.log(`Uploading: ${filePath} → s3://${bucket}/${objectKey} (${sizeMB} MB)`);

	const body = readFileSync(filePath);
	await s3.send(
		new PutObjectCommand({
			Bucket: bucket,
			Key: objectKey,
			Body: body,
			ContentType: "application/octet-stream",
		}),
	);

	console.log(`✓ Uploaded: s3://${bucket}/${objectKey}`);
	return objectKey;
}
