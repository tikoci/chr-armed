/**
 * AWS module re-exports for clean public API.
 */

export {
	resolveRegion,
	verifyCredentials,
	createEC2Client,
	createS3Client,
	createEC2ICClient,
	createIAMClient,
	type AwsContext,
} from "./auth.ts";

export {
	bucketName,
	ensureBucket,
	uploadObject,
} from "./s3.ts";

export {
	importSnapshot,
	waitForImportSnapshot,
	registerImage,
	deregisterImage,
} from "./image.ts";

export {
	getDefaultVpcId,
	ensureSecurityGroup,
	lockDownSecurityGroup,
	openPorts,
	deleteSecurityGroup,
	PORT_PRESETS,
} from "./network.ts";

export {
	instanceTypeForArch,
	launchInstance,
	waitForInstance,
	getInstancePublicIp,
	describeInstance,
	terminateInstance,
} from "./instance.ts";

export {
	setupSerialConsole,
	sendConsoleCommands,
	findDefaultSshKey,
	findDefaultSshPublicKey,
} from "./console.ts";

export {
	ensureVmimportRole,
	enableSerialConsole,
} from "./setup.ts";
