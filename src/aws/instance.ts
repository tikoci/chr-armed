/**
 * AWS EC2 instance lifecycle management.
 *
 * Handles launching, waiting, IP lookup, and termination of CHR instances.
 * Supports both ARM64 (t4g.micro) and x86 (t3.micro) instance types.
 */

import {
	DescribeInstancesCommand,
	type EC2Client,
	RunInstancesCommand,
	TerminateInstancesCommand,
	waitUntilInstanceRunning,
} from "@aws-sdk/client-ec2";

export interface LaunchOptions {
	imageId: string;
	instanceType: string;
	securityGroupId: string;
	subnetId?: string;
	displayName: string;
	keyName?: string;
}

/** Select instance type based on architecture. */
export function instanceTypeForArch(arch: "arm64" | "x86"): string {
	return arch === "arm64" ? "t4g.micro" : "t3.micro";
}

/** Launch an EC2 instance. Returns the instance ID. */
export async function launchInstance(
	ec2: EC2Client,
	opts: LaunchOptions,
): Promise<string> {
	console.log(`Launching instance: ${opts.displayName} (${opts.instanceType})`);

	const params: Record<string, unknown> = {
		ImageId: opts.imageId,
		InstanceType: opts.instanceType,
		MinCount: 1,
		MaxCount: 1,
		SecurityGroupIds: [opts.securityGroupId],
		TagSpecifications: [
			{
				ResourceType: "instance",
				Tags: [
					{ Key: "Name", Value: opts.displayName },
					{ Key: "ManagedBy", Value: "chr-armed" },
				],
			},
		],
	};

	if (opts.subnetId) {
		(params as Record<string, unknown>).SubnetId = opts.subnetId;
	}

	const result = await ec2.send(new RunInstancesCommand(params as never));

	const instanceId = result.Instances?.[0]?.InstanceId;
	if (!instanceId) throw new Error("RunInstances returned no instance ID");

	console.log(`Instance launched: ${instanceId}`);
	return instanceId;
}

/** Wait for an instance to reach "running" state. */
export async function waitForInstance(
	ec2: EC2Client,
	instanceId: string,
	timeoutMs = 180_000,
): Promise<void> {
	console.log(`Waiting for instance ${instanceId} to be running...`);

	try {
		await waitUntilInstanceRunning(
			{ client: ec2, maxWaitTime: Math.floor(timeoutMs / 1000), minDelay: 5, maxDelay: 15 },
			{ InstanceIds: [instanceId] },
		);
		console.log(`✓ Instance running: ${instanceId}`);
	} catch {
		throw new Error(`Instance ${instanceId} did not reach running state within ${timeoutMs / 1000}s`);
	}
}

/** Get the public IP of an instance. */
export async function getInstancePublicIp(
	ec2: EC2Client,
	instanceId: string,
): Promise<string | null> {
	const result = await ec2.send(
		new DescribeInstancesCommand({ InstanceIds: [instanceId] }),
	);

	const instance = result.Reservations?.[0]?.Instances?.[0];
	return instance?.PublicIpAddress || null;
}

/** Get full instance info. */
export async function describeInstance(
	ec2: EC2Client,
	instanceId: string,
): Promise<{
	instanceId: string;
	state: string;
	publicIp: string | null;
	privateIp: string | null;
	instanceType: string;
	availabilityZone: string;
}> {
	const result = await ec2.send(
		new DescribeInstancesCommand({ InstanceIds: [instanceId] }),
	);

	const instance = result.Reservations?.[0]?.Instances?.[0];
	if (!instance) throw new Error(`Instance ${instanceId} not found`);

	return {
		instanceId: instance.InstanceId || instanceId,
		state: instance.State?.Name || "unknown",
		publicIp: instance.PublicIpAddress || null,
		privateIp: instance.PrivateIpAddress || null,
		instanceType: instance.InstanceType || "unknown",
		availabilityZone: instance.Placement?.AvailabilityZone || "unknown",
	};
}

/** Terminate an instance. */
export async function terminateInstance(
	ec2: EC2Client,
	instanceId: string,
): Promise<void> {
	console.log(`Terminating instance: ${instanceId}`);
	await ec2.send(
		new TerminateInstancesCommand({ InstanceIds: [instanceId] }),
	);
	console.log(`✓ Termination initiated: ${instanceId}`);
}
