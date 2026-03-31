/**
 * AWS EC2 networking — security group management for CHR instances.
 *
 * Same lock→boot→provision→open pattern as OCI security lists:
 * 1. Create security group with no ingress (locked down)
 * 2. Boot instance with this security group
 * 3. Configure RouterOS via serial console
 * 4. Add ingress rules for requested ports
 *
 * Uses the default VPC (simpler than OCI's VCN creation).
 */

import {
	AuthorizeSecurityGroupIngressCommand,
	CreateSecurityGroupCommand,
	DeleteSecurityGroupCommand,
	DescribeSecurityGroupsCommand,
	DescribeVpcsCommand,
	type EC2Client,
	RevokeSecurityGroupIngressCommand,
} from "@aws-sdk/client-ec2";

/** Port preset definitions (same as OCI). */
export const PORT_PRESETS: Record<string, { port: number; protocol: string; description: string }[]> = {
	ssh: [{ port: 22, protocol: "tcp", description: "SSH" }],
	webfig: [
		{ port: 80, protocol: "tcp", description: "HTTP (WebFig)" },
		{ port: 443, protocol: "tcp", description: "HTTPS (WebFig)" },
	],
	winbox: [{ port: 8291, protocol: "tcp", description: "WinBox" }],
	api: [
		{ port: 8728, protocol: "tcp", description: "API" },
		{ port: 8729, protocol: "tcp", description: "API-SSL" },
	],
};

const SG_NAME = "chr-armed-sg";
const SG_DESCRIPTION = "chr-armed: MikroTik CHR security group";

/** Get the default VPC ID. */
export async function getDefaultVpcId(ec2: EC2Client): Promise<string> {
	const result = await ec2.send(
		new DescribeVpcsCommand({
			Filters: [{ Name: "isDefault", Values: ["true"] }],
		}),
	);

	const vpc = result.Vpcs?.[0];
	if (!vpc?.VpcId) {
		throw new Error("No default VPC found. Create one with: aws ec2 create-default-vpc");
	}
	return vpc.VpcId;
}

/** Find or create the chr-armed security group. Returns the security group ID. */
export async function ensureSecurityGroup(
	ec2: EC2Client,
	vpcId: string,
): Promise<string> {
	// Check if it already exists
	try {
		const result = await ec2.send(
			new DescribeSecurityGroupsCommand({
				Filters: [
					{ Name: "group-name", Values: [SG_NAME] },
					{ Name: "vpc-id", Values: [vpcId] },
				],
			}),
		);
		const existing = result.SecurityGroups?.[0];
		if (existing?.GroupId) {
			console.log(`Security group exists: ${existing.GroupId} (${SG_NAME})`);
			return existing.GroupId;
		}
	} catch {
		// Not found, will create
	}

	console.log(`Creating security group: ${SG_NAME}`);
	const result = await ec2.send(
		new CreateSecurityGroupCommand({
			GroupName: SG_NAME,
			Description: SG_DESCRIPTION,
			VpcId: vpcId,
		}),
	);

	const sgId = result.GroupId;
	if (!sgId) throw new Error("CreateSecurityGroup returned no ID");

	// Revoke default egress? No — keep default egress (all outbound allowed).
	// Just don't add any ingress rules (locked down by default).
	console.log(`✓ Created security group: ${sgId}`);
	return sgId;
}

/** Lock down security group — remove all ingress rules. */
export async function lockDownSecurityGroup(
	ec2: EC2Client,
	sgId: string,
): Promise<void> {
	console.log(`Locking down security group: ${sgId}`);

	const result = await ec2.send(
		new DescribeSecurityGroupsCommand({ GroupIds: [sgId] }),
	);
	const sg = result.SecurityGroups?.[0];
	if (!sg) throw new Error(`Security group ${sgId} not found`);

	const permissions = sg.IpPermissions || [];
	if (permissions.length === 0) {
		console.log("  Already locked down (no ingress rules)");
		return;
	}

	await ec2.send(
		new RevokeSecurityGroupIngressCommand({
			GroupId: sgId,
			IpPermissions: permissions,
		}),
	);
	console.log(`✓ Removed ${permissions.length} ingress rule(s)`);
}

/** Open ports on the security group based on presets. */
export async function openPorts(
	ec2: EC2Client,
	sgId: string,
	presets: string[],
): Promise<void> {
	const rules = presets.flatMap((name) => {
		const preset = PORT_PRESETS[name];
		if (!preset) {
			console.warn(`Unknown port preset: ${name}`);
			return [];
		}
		return preset;
	});

	if (rules.length === 0) return;

	console.log(`Opening ports on ${sgId}: ${presets.join(", ")}`);

	// Also add ICMP
	const permissions = [
		...rules.map((r) => ({
			IpProtocol: r.protocol,
			FromPort: r.port,
			ToPort: r.port,
			IpRanges: [{ CidrIp: "0.0.0.0/0", Description: `chr-armed: ${r.description}` }],
		})),
		{
			IpProtocol: "icmp",
			FromPort: -1,
			ToPort: -1,
			IpRanges: [{ CidrIp: "0.0.0.0/0", Description: "chr-armed: ICMP" }],
		},
	];

	try {
		await ec2.send(
			new AuthorizeSecurityGroupIngressCommand({
				GroupId: sgId,
				IpPermissions: permissions,
			}),
		);
		console.log(`✓ Opened ${rules.length} port rule(s) + ICMP`);
	} catch (err: unknown) {
		// Ignore duplicate rule errors
		if ((err as { name?: string }).name === "InvalidPermission.Duplicate") {
			console.log("  Some rules already exist (OK)");
		} else {
			throw err;
		}
	}
}

/** Delete the chr-armed security group. */
export async function deleteSecurityGroup(
	ec2: EC2Client,
	sgId: string,
): Promise<void> {
	console.log(`Deleting security group: ${sgId}`);
	try {
		await ec2.send(new DeleteSecurityGroupCommand({ GroupId: sgId }));
		console.log("✓ Deleted");
	} catch (err: unknown) {
		if ((err as { name?: string }).name === "InvalidGroup.NotFound") {
			console.log("  Already deleted");
		} else {
			throw err;
		}
	}
}
