/**
 * Oracle Cloud Networking — VCN, subnet, gateway, and security list management.
 *
 * Creates the minimal networking stack needed to launch a CHR instance
 * with a public IP: VCN → Internet Gateway → Route Table → Security List → Subnet.
 *
 * RouterOS CHR needs inbound: SSH (22), WinBox (8291), WebFig (80/443), API (8728/8729).
 *
 * API Reference: https://docs.oracle.com/en-us/iaas/api/#/en/iaas/
 */

import { type OciCredentials, ociRequest } from "./auth.ts";

const SERVICE = "iaas";

// --- Types ---

export interface VcnInfo {
	id: string;
	displayName: string;
	cidrBlock: string;
	lifecycleState: string;
	defaultRouteTableId: string;
	defaultSecurityListId: string;
	defaultDhcpOptionsId: string;
}

export interface SubnetInfo {
	id: string;
	displayName: string;
	cidrBlock: string;
	vcnId: string;
	lifecycleState: string;
}

export interface InternetGatewayInfo {
	id: string;
	displayName: string;
	lifecycleState: string;
	isEnabled: boolean;
}

export interface NetworkStack {
	vcnId: string;
	subnetId: string;
	internetGatewayId: string;
	securityListId: string;
	routeTableId: string;
}

// --- VCN ---

/** List VCNs in a compartment. */
export async function listVcns(creds: OciCredentials, compartmentId?: string): Promise<VcnInfo[]> {
	const cid = compartmentId || creds.compartmentId;
	const path = `/20160918/vcns?compartmentId=${encodeURIComponent(cid)}`;
	const response = await ociRequest("GET", SERVICE, path, creds);
	if (!response.ok) {
		throw new Error(`Failed to list VCNs: ${response.status} ${await response.text()}`);
	}
	return (await response.json()) as VcnInfo[];
}

/** Create a VCN. */
export async function createVcn(
	creds: OciCredentials,
	displayName: string,
	cidrBlock = "10.0.0.0/16",
	compartmentId?: string,
): Promise<VcnInfo> {
	const cid = compartmentId || creds.compartmentId;
	console.log(`Creating VCN: ${displayName} (${cidrBlock})`);

	const body = {
		compartmentId: cid,
		displayName,
		cidrBlock,
		dnsLabel: "chr",
	};

	const response = await ociRequest("POST", SERVICE, "/20160918/vcns", creds, body);
	if (!response.ok) {
		throw new Error(`VCN creation failed: ${response.status} ${await response.text()}`);
	}

	const vcn = (await response.json()) as VcnInfo;
	console.log(`VCN created: ${vcn.id}`);
	return vcn;
}

/** Delete a VCN. */
export async function deleteVcn(creds: OciCredentials, vcnId: string): Promise<void> {
	console.log(`Deleting VCN: ${vcnId}`);
	const response = await ociRequest("DELETE", SERVICE, `/20160918/vcns/${vcnId}`, creds);
	if (!response.ok && response.status !== 404) {
		throw new Error(`VCN delete failed: ${response.status} ${await response.text()}`);
	}
}

// --- Internet Gateway ---

/** Create an internet gateway for the VCN. */
export async function createInternetGateway(
	creds: OciCredentials,
	vcnId: string,
	displayName = "chr-igw",
	compartmentId?: string,
): Promise<InternetGatewayInfo> {
	const cid = compartmentId || creds.compartmentId;
	console.log(`Creating internet gateway: ${displayName}`);

	const body = {
		compartmentId: cid,
		vcnId,
		displayName,
		isEnabled: true,
	};

	const response = await ociRequest("POST", SERVICE, "/20160918/internetGateways", creds, body);
	if (!response.ok) {
		throw new Error(`IGW creation failed: ${response.status} ${await response.text()}`);
	}

	const igw = (await response.json()) as InternetGatewayInfo;
	console.log(`Internet gateway created: ${igw.id}`);
	return igw;
}

/** Delete an internet gateway. */
export async function deleteInternetGateway(creds: OciCredentials, igwId: string): Promise<void> {
	console.log(`Deleting internet gateway: ${igwId}`);
	const response = await ociRequest(
		"DELETE",
		SERVICE,
		`/20160918/internetGateways/${igwId}`,
		creds,
	);
	if (!response.ok && response.status !== 404) {
		throw new Error(`IGW delete failed: ${response.status} ${await response.text()}`);
	}
}

// --- Route Table ---

/** Update the default route table to route 0.0.0.0/0 through the internet gateway. */
export async function setDefaultRoute(
	creds: OciCredentials,
	routeTableId: string,
	internetGatewayId: string,
): Promise<void> {
	console.log(`Setting default route → ${internetGatewayId}`);

	const body = {
		routeRules: [
			{
				destination: "0.0.0.0/0",
				destinationType: "CIDR_BLOCK",
				networkEntityId: internetGatewayId,
			},
		],
	};

	const response = await ociRequest(
		"PUT",
		SERVICE,
		`/20160918/routeTables/${routeTableId}`,
		creds,
		body,
	);
	if (!response.ok) {
		throw new Error(`Route table update failed: ${response.status} ${await response.text()}`);
	}
	console.log("Default route set");
}

// --- Security List ---

/**
 * Update the default security list for RouterOS CHR.
 *
 * Ingress: SSH(22), HTTP(80), HTTPS(443), WinBox(8291), API(8728), API-SSL(8729)
 * Egress: all traffic (required for RouterOS to reach upgrade server, NTP, etc.)
 */
export async function setSecurityRules(
	creds: OciCredentials,
	securityListId: string,
): Promise<void> {
	console.log("Setting security list rules for RouterOS CHR");

	const tcpIngress = (port: number, desc: string) => ({
		source: "0.0.0.0/0",
		protocol: "6", // TCP
		isStateless: false,
		tcpOptions: { destinationPortRange: { min: port, max: port } },
		description: desc,
	});

	const body = {
		ingressSecurityRules: [
			tcpIngress(22, "SSH"),
			tcpIngress(80, "WebFig HTTP"),
			tcpIngress(443, "WebFig HTTPS"),
			tcpIngress(8291, "WinBox"),
			tcpIngress(8728, "RouterOS API"),
			tcpIngress(8729, "RouterOS API-SSL"),
			{
				source: "0.0.0.0/0",
				protocol: "1", // ICMP
				isStateless: false,
				description: "ICMP (ping)",
			},
		],
		egressSecurityRules: [
			{
				destination: "0.0.0.0/0",
				protocol: "all",
				isStateless: false,
				description: "Allow all egress",
			},
		],
	};

	const response = await ociRequest(
		"PUT",
		SERVICE,
		`/20160918/securityLists/${securityListId}`,
		creds,
		body,
	);
	if (!response.ok) {
		throw new Error(`Security list update failed: ${response.status} ${await response.text()}`);
	}
	console.log("Security rules set (SSH, WebFig, WinBox, API, ICMP)");
}

/** Well-known RouterOS port sets for security list management. */
export const PORT_PRESETS: Record<string, { port: number; desc: string }[]> = {
	ssh: [{ port: 22, desc: "SSH" }],
	webfig: [
		{ port: 80, desc: "WebFig HTTP" },
		{ port: 443, desc: "WebFig HTTPS" },
	],
	winbox: [{ port: 8291, desc: "WinBox" }],
	api: [
		{ port: 8728, desc: "RouterOS API" },
		{ port: 8729, desc: "RouterOS API-SSL" },
	],
};

/**
 * Set security list to locked-down state — no public ingress, egress only.
 * Used during initial boot before RouterOS is configured with a password.
 */
export async function setLockedDownRules(
	creds: OciCredentials,
	securityListId: string,
): Promise<void> {
	console.log("Locking down security list (no public ingress)");

	const body = {
		ingressSecurityRules: [],
		egressSecurityRules: [
			{
				destination: "0.0.0.0/0",
				protocol: "all",
				isStateless: false,
				description: "Allow all egress",
			},
		],
	};

	const response = await ociRequest(
		"PUT",
		SERVICE,
		`/20160918/securityLists/${securityListId}`,
		creds,
		body,
	);
	if (!response.ok) {
		throw new Error(`Security list lockdown failed: ${response.status} ${await response.text()}`);
	}
	console.log("Security list locked down");
}

/**
 * Open specific ports on the security list.
 * @param portSets - Array of preset names: "ssh", "webfig", "winbox", "api"
 */
export async function setOpenRules(
	creds: OciCredentials,
	securityListId: string,
	portSets: string[],
): Promise<void> {
	const tcpIngress = (port: number, desc: string) => ({
		source: "0.0.0.0/0",
		protocol: "6",
		isStateless: false,
		tcpOptions: { destinationPortRange: { min: port, max: port } },
		description: desc,
	});

	const ingressRules: Array<Record<string, unknown>> = [];
	for (const name of portSets) {
		const ports = PORT_PRESETS[name];
		if (!ports) {
			console.warn(
				`Unknown port preset: ${name} (available: ${Object.keys(PORT_PRESETS).join(", ")})`,
			);
			continue;
		}
		for (const p of ports) {
			ingressRules.push(tcpIngress(p.port, p.desc));
		}
	}

	// Always allow ICMP
	ingressRules.push({
		source: "0.0.0.0/0",
		protocol: "1",
		isStateless: false,
		description: "ICMP (ping)",
	});

	const openPorts = ingressRules.filter((r) => r.tcpOptions).map((r) => r.description);
	console.log(`Opening ports: ${openPorts.join(", ")}`);

	const body = {
		ingressSecurityRules: ingressRules,
		egressSecurityRules: [
			{
				destination: "0.0.0.0/0",
				protocol: "all",
				isStateless: false,
				description: "Allow all egress",
			},
		],
	};

	const response = await ociRequest(
		"PUT",
		SERVICE,
		`/20160918/securityLists/${securityListId}`,
		creds,
		body,
	);
	if (!response.ok) {
		throw new Error(`Security list update failed: ${response.status} ${await response.text()}`);
	}
	console.log("Security list updated");
}

// --- Subnet ---

/** Create a public subnet in the VCN. */
export async function createSubnet(
	creds: OciCredentials,
	vcnId: string,
	routeTableId: string,
	securityListId: string,
	dhcpOptionsId: string,
	displayName = "chr-subnet",
	cidrBlock = "10.0.0.0/24",
	compartmentId?: string,
): Promise<SubnetInfo> {
	const cid = compartmentId || creds.compartmentId;
	console.log(`Creating subnet: ${displayName} (${cidrBlock})`);

	const body = {
		compartmentId: cid,
		vcnId,
		displayName,
		cidrBlock,
		routeTableId,
		securityListIds: [securityListId],
		dhcpOptionsId,
		dnsLabel: "chr",
		prohibitPublicIpOnVnic: false,
	};

	const response = await ociRequest("POST", SERVICE, "/20160918/subnets", creds, body);
	if (!response.ok) {
		throw new Error(`Subnet creation failed: ${response.status} ${await response.text()}`);
	}

	const subnet = (await response.json()) as SubnetInfo;
	console.log(`Subnet created: ${subnet.id}`);
	return subnet;
}

/** Delete a subnet. */
export async function deleteSubnet(creds: OciCredentials, subnetId: string): Promise<void> {
	console.log(`Deleting subnet: ${subnetId}`);
	const response = await ociRequest("DELETE", SERVICE, `/20160918/subnets/${subnetId}`, creds);
	if (!response.ok && response.status !== 404) {
		throw new Error(`Subnet delete failed: ${response.status} ${await response.text()}`);
	}
}

// --- Orchestration ---

/**
 * Create the full networking stack for CHR instances.
 * Idempotent: if a VCN named "chr-vcn" already exists, reuses it.
 */
export async function setupNetwork(creds: OciCredentials): Promise<NetworkStack> {
	// Check for existing VCN
	const existing = await listVcns(creds);
	const chrVcn = existing.find(
		(v) => v.displayName === "chr-vcn" && v.lifecycleState === "AVAILABLE",
	);

	if (chrVcn) {
		console.log(`Using existing VCN: ${chrVcn.id}`);
		// Find existing subnet
		const { listSubnets } = await import("./instance.ts");
		const subnets = await listSubnets(creds);
		const chrSubnet = subnets.find((s) => s.vcnId === chrVcn.id);

		if (chrSubnet) {
			console.log(`Using existing subnet: ${chrSubnet.id}`);
			return {
				vcnId: chrVcn.id,
				subnetId: chrSubnet.id,
				internetGatewayId: "",
				securityListId: chrVcn.defaultSecurityListId,
				routeTableId: chrVcn.defaultRouteTableId,
			};
		}
	}

	// Create fresh stack
	const vcn = await createVcn(creds, "chr-vcn");
	const igw = await createInternetGateway(creds, vcn.id);

	await setDefaultRoute(creds, vcn.defaultRouteTableId, igw.id);
	await setSecurityRules(creds, vcn.defaultSecurityListId);

	const subnet = await createSubnet(
		creds,
		vcn.id,
		vcn.defaultRouteTableId,
		vcn.defaultSecurityListId,
		vcn.defaultDhcpOptionsId,
	);

	return {
		vcnId: vcn.id,
		subnetId: subnet.id,
		internetGatewayId: igw.id,
		securityListId: vcn.defaultSecurityListId,
		routeTableId: vcn.defaultRouteTableId,
	};
}

/**
 * Tear down the full networking stack.
 * Deletes in reverse order: subnet → IGW → route rules → VCN.
 */
export async function teardownNetwork(creds: OciCredentials, stack: NetworkStack): Promise<void> {
	console.log("Tearing down network stack...");
	await deleteSubnet(creds, stack.subnetId);

	if (stack.internetGatewayId) {
		// Clear routes before deleting IGW
		await setDefaultRoute(creds, stack.routeTableId, stack.internetGatewayId).catch(() => {});
		const clearBody = { routeRules: [] };
		await ociRequest(
			"PUT",
			SERVICE,
			`/20160918/routeTables/${stack.routeTableId}`,
			creds,
			clearBody,
		);
		await deleteInternetGateway(creds, stack.internetGatewayId);
	}

	await deleteVcn(creds, stack.vcnId);
	console.log("Network stack torn down");
}
