export { loadCredentials, signRequest, ociRequest, apiHost } from "./auth.ts";
export type { OciCredentials, OciSignedHeaders } from "./auth.ts";

export { getNamespace, ensureBucket, uploadObject, createPar } from "./bucket.ts";

export {
	importImage,
	waitForImage,
	setImageShapeCompatibility,
	removeNonArmShapes,
	deleteImage,
} from "./image.ts";
export type { ImageImportOptions, ImageInfo } from "./image.ts";

export {
	listAvailabilityDomains,
	listSubnets,
	launchInstance,
	waitForInstance,
	getInstancePublicIp,
	terminateInstance,
} from "./instance.ts";
export type { LaunchOptions, InstanceInfo } from "./instance.ts";

export {
	setupNetwork,
	teardownNetwork,
	listVcns,
	createVcn,
	deleteVcn,
	createInternetGateway,
	deleteInternetGateway,
	setDefaultRoute,
	setSecurityRules,
	createSubnet,
	deleteSubnet,
} from "./network.ts";
export type { VcnInfo, SubnetInfo, InternetGatewayInfo, NetworkStack } from "./network.ts";
