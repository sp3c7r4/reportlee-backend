import type { PutObjectCommand } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";

const send = vi.fn(async (_cmd: PutObjectCommand) => ({}));
vi.mock("@aws-sdk/client-s3", async (orig) => ({
	...(await orig<typeof import("@aws-sdk/client-s3")>()),
	S3Client: class {
		send = send;
	},
}));
vi.mock("@/config", () => ({
	config: {
		aws: {
			region: "us-east-1",
			accessKeyId: "id",
			secretAccessKey: "secret",
			s3Bucket: "media",
			s3KeyPrefix: "staging/",
		},
	},
}));

describe("storage key prefix", () => {
	it("writes under the prefix but returns the unprefixed key", async () => {
		const { StorageService } = await import("@/services/storage.service");
		const out = await StorageService.getInstance().upload({
			key: "avatars/a.png",
			body: Buffer.from("x"),
			contentType: "image/png",
		});
		const cmd = send.mock.calls[0]?.[0];
		expect(cmd?.input.Key).toBe("staging/avatars/a.png");
		expect(out.key).toBe("avatars/a.png");
	});
});
