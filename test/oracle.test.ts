import { describe, expect, test } from "bun:test";
import { type OciCredentials, signRequest } from "../src/oracle/auth.ts";

// Use a test RSA key pair for signing tests (not real credentials)
const TEST_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDEl+CSvMhUrA9C
mZ5tGfH+3BmXa7+9Dte4mvc0bk3rE6nHjdm2mc6EsEi4toWSQozzu/0t34ALIcNJ
wuGcp8ttaR89Uz94UZIFk3luvLXWs2/LNOM/n7SnMZzq3bb/JmJyklwtryb946CY
qCQWEOkRVkvjzR8SqgsuR0hzoDpfuJu3B/6XvySZaGik9QZ4hImV3dUyh0ynsmPl
hCQJ/nopBng1fKhuKYpkA1bPo7TJiNZ/L8bDWHgzg7dT0NgVe34y6uHznozbmkRD
xn5CjMVmmQC8GlUXurqRtKLmfe9Qiq0hBk6pUpsKKgpgEHmiMsNUjjDVygaJlPoj
8rb2mZk9AgMBAAECggEAEKGjcCNRAVTGPIVzEScv2ummfDIARQ+J5J/h7olJLAXi
uzNlagMmC2fZQLZao3TgDsiZeRvrOnkPPkcipgmawwIXKfpIDtCiMIWS5HFJ76sI
RKH2enRZqKFT9WY8LBnq6M1rLe3ShL0Q+4krkF0hRbdN8UYlOenkmA3HJwnOYzi8
hFGSV50o0JlwWubGPrgFq+/YnX/HHCtSHelKkMx7h2tgfByeGm2ED26+4wOYPSx2
x6yNSJOHUWYINNVc3q7RXS8NtmP8GZYy6cjwOVnotNmkOqD5kVGYa7F9iMPDoaZ+
181jdJnO3xZLN3KBQBd3/J294jlz8ISTovDV+5fLMwKBgQD0pzt0BLrtY9q9+Gg3
JDucIti4yub3s1U8Db8VaSXnIfwel5xwgh+7LV9icp2FMCpgXc0ZmmU+5ssDlHdF
GOvUB3k/OgzBADAl8JiuUv5jmgdiPYI6g0oEg9+a4a7LBfoKxlF7KuYM121wLw4g
hJViLkkklrVHAJCvncX0KH/5rwKBgQDNtgdmiVfQ78q6i++xaLo4KiOJc2VxEnL7
hiTO7FGtUZGiPS3Zbi116C1uRvomkarHe1k41pgqTSAhcrseyLthMmt+pu3sFmkX
6YNVoIwOjNHE3InmqHHB6XOV3IN5BODs+boCPrvjNDO4fRadISVqv+peG+sPS/hP
qZT99heS0wKBgEF0lKV/tntY4ec9lLRcD07Ay/b04kKXSlCc5OjXjvp9zzRoH8TC
K7cqdoCiZZ6CunO55OvasQfZO6ujhx2Hg2Dg9wGBiHQClt8vtcm+Dq2bQip4hmUd
RypaFfMcOmW7HaDQWnB3k8EPygnfrQnqLwVrmMofQDTU4+D4d0PRqhulAoGAA6KB
wvgOSyzRgjZSx+m30KI9+oHFexf+XB9kqxtV3iAg2KMIGl1uBDVUCCzM4r2ULO4r
B2wTSDwQo0aps8OMPA1uBNDiR1emB7wii/LIRsGKO1ZCQYcca3a6ih1ZXVwOtWE8
Pinpm/wiJdJgAerCBH7bn0oS/zQycQXoEgy1Ie0CgYEAgu5rYyOdrRkNTP+nsmvD
AcBFhYnDGlhV0T3V+FQmh7rMtvzjLfTdXg3bA6oRW9iUmnSij0zUeQ8m8OAI7fl/
kS7bp9F86x2rSqZmBGtxX3iX+1hg2+7rGpcrnoG9x92R5/XxKK+3zOXbLfZElEaO
q3X3eDZbZcwf7nyLEod3bb0=
-----END PRIVATE KEY-----`;

const testCreds: OciCredentials = {
	tenancyOcid: "ocid1.tenancy.oc1..test",
	userOcid: "ocid1.user.oc1..test",
	fingerprint: "aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99",
	privateKey: TEST_PRIVATE_KEY,
	region: "us-ashburn-1",
	compartmentId: "ocid1.compartment.oc1..test",
};

describe("oracle auth", () => {
	test("signRequest produces valid authorization header", () => {
		const headers = signRequest(
			"GET",
			"/n/",
			"objectstorage.us-ashburn-1.oraclecloud.com",
			testCreds,
		);

		expect(headers.authorization).toContain('Signature version="1"');
		expect(headers.authorization).toContain('algorithm="rsa-sha256"');
		expect(headers.authorization).toContain("keyId=");
		expect(headers.authorization).toContain("signature=");
		expect(headers.date).toBeTruthy();
		expect(headers.host).toBe("objectstorage.us-ashburn-1.oraclecloud.com");
	});

	test("signRequest includes body headers for POST", () => {
		const body = JSON.stringify({ name: "test-bucket" });
		const headers = signRequest(
			"POST",
			"/n/namespace/b/",
			"objectstorage.us-ashburn-1.oraclecloud.com",
			testCreds,
			body,
		);

		expect(headers["content-type"]).toBe("application/json");
		expect(headers["content-length"]).toBe(String(body.length));
		expect(headers["x-content-sha256"]).toBeTruthy();
		expect(headers.authorization).toContain("content-type");
		expect(headers.authorization).toContain("x-content-sha256");
	});

	test("signRequest GET does not include body headers", () => {
		const headers = signRequest("GET", "/test", "iaas.us-ashburn-1.oraclecloud.com", testCreds);

		expect(headers["content-type"]).toBeUndefined();
		expect(headers["x-content-sha256"]).toBeUndefined();
	});
});
