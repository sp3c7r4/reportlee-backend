import { describe, expect, it } from "vitest";
import { EnvSchema } from "@/config/env";

/* @info - Pure schema test. Only the fields the guard looks at differ between cases. */
const base = {
	NODE_ENV: "production",
	FRONTEND_URL: "https://reportlee.app",
	ROOT_DOMAIN: "https://reportlee.app",
};
const issues = (over: Record<string, string>) => {
	const r = EnvSchema.safeParse({ ...process.env, ...base, ...over });
	return r.success ? [] : r.error.issues.map((i) => i.path.join("."));
};

describe("email link addresses", () => {
	it("refuse localhost in production and staging", () => {
		expect(issues({ FRONTEND_URL: "http://localhost:3000" })).toContain(
			"FRONTEND_URL",
		);
		expect(
			issues({ NODE_ENV: "staging", ROOT_DOMAIN: "http://localhost:3000" }),
		).toContain("ROOT_DOMAIN");
	});
	it("allow localhost in development", () => {
		const i = issues({
			NODE_ENV: "development",
			FRONTEND_URL: "http://localhost:3002",
			ROOT_DOMAIN: "http://localhost:3002",
		});
		expect(i).not.toContain("FRONTEND_URL");
		expect(i).not.toContain("ROOT_DOMAIN");
	});
});
