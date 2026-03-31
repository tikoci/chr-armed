/**
 * Oracle Cloud Compute — instance launch and management.
 *
 * Launches CHR on VM.Standard.A1.Flex (ARM64 Ampere) shape.
 * Handles VCN/subnet discovery and instance lifecycle.
 *
 * API Reference: https://docs.oracle.com/en-us/iaas/api/#/en/iaas/
 */

import { type OciCredentials, ociRequest } from "./auth.ts";

const SERVICE = "iaas";

export interface LaunchOptions {
	imageId: string;
	displayName: string;
	shape?: string;
	ocpus?: number;
	memoryInGBs?: number;
	subnetId: string;
	compartmentId?: string;
	availabilityDomain: string;
}

export interface InstanceInfo {
	id: string;
	displayName: string;
	lifecycleState: string;
	region: string;
	shape: string;
	timeCreated: string;
}

/** List availability domains in the tenancy. */
export async function listAvailabilityDomains(
	creds: OciCredentials,
): Promise<Array<{ name: string; id: string }>> {
	const path = `/20160918/availabilityDomains?compartmentId=${encodeURIComponent(creds.compartmentId)}`;
	const response = await ociRequest("GET", "identity", path, creds);
	if (!response.ok) {
		throw new Error(`Failed to list ADs: ${response.status} ${await response.text()}`);
	}
	return (await response.json()) as Array<{ name: string; id: string }>;
}

/** List subnets in a compartment. */
export async function listSubnets(
	creds: OciCredentials,
	compartmentId?: string,
): Promise<Array<{ id: string; displayName: string; vcnId: string }>> {
	const cid = compartmentId || creds.compartmentId;
	const path = `/20160918/subnets?compartmentId=${encodeURIComponent(cid)}`;
	const response = await ociRequest("GET", SERVICE, path, creds);
	if (!response.ok) {
		throw new Error(`Failed to list subnets: ${response.status}`);
	}
	return (await response.json()) as Array<{ id: string; displayName: string; vcnId: string }>;
}

/** Launch an instance from a custom CHR image. */
export async function launchInstance(creds: OciCredentials, opts: LaunchOptions): Promise<string> {
	const compartmentId = opts.compartmentId || creds.compartmentId;
	const shape = opts.shape || "VM.Standard.A1.Flex";

	console.log(`Launching instance: ${opts.displayName} (${shape})`);

	const body: Record<string, unknown> = {
		compartmentId,
		displayName: opts.displayName,
		availabilityDomain: opts.availabilityDomain,
		shape,
		sourceDetails: {
			sourceType: "image",
			imageId: opts.imageId,
		},
		createVnicDetails: {
			subnetId: opts.subnetId,
			assignPublicIp: true,
		},
	};

	// Flex shapes need explicit OCPU/memory config
	if (shape.includes(".Flex")) {
		body.shapeConfig = {
			ocpus: opts.ocpus || 1,
			memoryInGBs: opts.memoryInGBs || 1,
		};
	}

	const response = await ociRequest("POST", SERVICE, "/20160918/instances", creds, body);
	if (!response.ok) {
		const text = await response.text();
		// "Out of host capacity" is common on free-tier A1.Flex — surface it clearly
		if (text.includes("Out of host capacity")) {
			throw new Error(
				"Out of host capacity — A1.Flex instances are oversubscribed in this region. " +
					"Retry later or try a different availability domain. " +
					"See: https://docs.oracle.com/iaas/Content/Compute/References/troubleshoot-out-of-host-capacity.htm",
			);
		}
		throw new Error(`Instance launch failed: ${response.status} ${text}`);
	}

	const result = (await response.json()) as InstanceInfo;
	console.log(`Instance launched: ${result.id} (state: ${result.lifecycleState})`);
	return result.id;
}

/** Wait for instance to reach RUNNING state. */
export async function waitForInstance(
	creds: OciCredentials,
	instanceId: string,
	timeoutMs = 300_000,
	pollIntervalMs = 10_000,
): Promise<InstanceInfo> {
	const start = Date.now();

	while (Date.now() - start < timeoutMs) {
		const response = await ociRequest("GET", SERVICE, `/20160918/instances/${instanceId}`, creds);
		if (!response.ok) {
			throw new Error(`Instance status check failed: ${response.status}`);
		}

		const instance = (await response.json()) as InstanceInfo;
		console.log(`Instance ${instanceId}: ${instance.lifecycleState}`);

		if (instance.lifecycleState === "RUNNING") return instance;
		if (instance.lifecycleState === "TERMINATED" || instance.lifecycleState === "FAILED") {
			throw new Error(`Instance failed: ${instance.lifecycleState}`);
		}

		await Bun.sleep(pollIntervalMs);
	}

	throw new Error(`Instance launch timed out after ${timeoutMs / 1000}s`);
}

/** Get the public IP of an instance's primary VNIC. */
export async function getInstancePublicIp(
	creds: OciCredentials,
	instanceId: string,
): Promise<string | null> {
	// List VNIC attachments
	const path = `/20160918/vnicAttachments?compartmentId=${encodeURIComponent(creds.compartmentId)}&instanceId=${encodeURIComponent(instanceId)}`;
	const response = await ociRequest("GET", SERVICE, path, creds);
	if (!response.ok) return null;

	const attachments = (await response.json()) as Array<{ vnicId: string }>;
	if (attachments.length === 0) return null;

	// Get VNIC details from the virtual-network service
	const vnicPath = `/20160918/vnics/${attachments[0].vnicId}`;
	const vnicResp = await ociRequest("GET", SERVICE, vnicPath, creds);
	if (!vnicResp.ok) return null;

	const vnic = (await vnicResp.json()) as { publicIp?: string };
	return vnic.publicIp || null;
}

/** Terminate an instance. */
export async function terminateInstance(creds: OciCredentials, instanceId: string): Promise<void> {
	console.log(`Terminating instance: ${instanceId}`);
	const response = await ociRequest("DELETE", SERVICE, `/20160918/instances/${instanceId}`, creds);
	if (!response.ok && response.status !== 404) {
		throw new Error(`Instance terminate failed: ${response.status}`);
	}
}
