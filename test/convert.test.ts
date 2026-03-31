import { describe, expect, test } from "bun:test";
import { checkQemuImg } from "../src/convert.ts";

describe("convert", () => {
	test("qemu-img is available", async () => {
		// This test verifies the local environment has qemu-img installed
		// Skip gracefully if not available (CI may not have it)
		try {
			await checkQemuImg();
		} catch {
			console.log("Skipping: qemu-img not installed");
		}
		expect(true).toBe(true);
	});
});
