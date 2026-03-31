import { describe, expect, test } from "bun:test";
import { chrDownloadUrl, chrImageName, resolveVersion } from "../src/versions.ts";

describe("versions", () => {
	test("chrDownloadUrl builds correct URL", () => {
		const url = chrDownloadUrl("7.16.2");
		expect(url).toBe("https://download.mikrotik.com/routeros/7.16.2/chr-7.16.2-arm64.img.zip");
	});

	test("chrImageName builds correct name", () => {
		expect(chrImageName("7.16.2")).toBe("chr-7.16.2-arm64");
	});

	test("resolveVersion fetches stable channel", async () => {
		const version = await resolveVersion("stable");
		expect(version).toMatch(/^\d+\.\d+/);
	});

	test("resolveVersion fetches long-term channel", async () => {
		const version = await resolveVersion("long-term");
		expect(version).toMatch(/^\d+\.\d+/);
	});
});
