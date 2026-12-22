/** Field media: video attachments, photo metadata flags, and the media-meta job. */
import "./helpers/auth";
import type { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("exifr", () => ({
	default: {
		parse: vi.fn(),
		gps: vi.fn(),
	},
}));

import exifr from "exifr";
import {
	flagsFor,
	metresBetween,
	runMediaMeta,
} from "@/modules/media/media-meta.service";
import { StorageService } from "@/services/storage.service";
import { buildApp, call } from "./helpers/app";
import { sessionFor } from "./helpers/auth";
import { resetTestDb, setupTestDb } from "./helpers/db";
import { createPeriod, createTeam } from "./helpers/factories";

const NOW = "2026-10-28T11:00:00.000Z";
const LONG = `<p>${"Met every partner on the list and closed five tickets."}</p>`;
const LAGOS = { latitude: 6.5244, longitude: 3.3792 };

describe("photo flags (pure)", () => {
	const report = { submittedAt: new Date(NOW), location: LAGOS };
	it("flags a photo older than two days and one far from the report", () => {
		expect(
			flagsFor({ capturedAt: new Date("2026-10-25T10:00:00Z") }, report),
		).toEqual(["photo_older_than_report"]);
		expect(
			flagsFor({ gps: { latitude: 6.6018, longitude: 3.3515 } }, report),
		).toEqual(["photo_far_from_report"]);
	});
	it("flags nothing for a fresh photo at the site, or when the report has no place", () => {
		expect(
			flagsFor(
				{ capturedAt: new Date("2026-10-28T09:00:00Z"), gps: LAGOS },
				report,
			),
		).toEqual([]);
		expect(
			flagsFor(
				{ gps: { latitude: 1, longitude: 1 } },
				{ ...report, location: null },
			),
		).toEqual([]);
	});
	it("measures about 8.7 km from Yaba to Lekki's side of the report", () => {
		expect(
			Math.round(metresBetween(LAGOS, { latitude: 6.6018, longitude: 3.3515 })),
		).toBeGreaterThan(8000);
	});
});

describe("field media over HTTP", () => {
	let app: Hono;
	let team: Awaited<ReturnType<typeof createTeam>>;
	let periodId: number;
	const req = async (
		userId: number,
		method: string,
		path: string,
		body?: unknown,
	) => call(app, method, path, { headers: await sessionFor(userId), body });

	beforeAll(async () => {
		await setupTestDb();
		app = await buildApp();
	});
	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(NOW));
		await resetTestDb();
		team = await createTeam();
		periodId = (
			await createPeriod(
				team.workspace.id,
				"2026-10-25T23:00:00.000Z",
				"2026-11-01T22:59:59.000Z",
				"2026-11-02T16:00:00.000Z",
				"Week of 26 October",
			)
		).id;
		vi.spyOn(
			StorageService.getInstance(),
			"generatePresignedUploadUrl",
		).mockImplementation((async (a: { key: string }) => ({
			url: "https://bucket.test/put",
			key: a.key,
			bucket: "b",
		})) as never);
	});

	const presign = (filename: string, size: number) =>
		req(team.staffUser.id, "POST", "/reports/attachments/presign", {
			filename,
			contentType: "video/mp4",
			size,
		});

	it("signs a 40 MB MP4, refuses 101 MB, and still refuses an exe", async () => {
		expect((await presign("site.mp4", 40 * 1024 * 1024)).status).toBe(201);
		expect((await presign("site.mp4", 101 * 1024 * 1024)).status).toBe(400);
		expect((await presign("site.exe", 10)).status).toBe(400);
	});

	it("signs the declared length so the bucket enforces it", async () => {
		await presign("site.mp4", 12345);
		expect(
			vi
				.mocked(StorageService.getInstance().generatePresignedUploadUrl)
				.mock.calls.at(-1)?.[0],
		).toMatchObject({ contentLength: 12345 });
	});

	it("still caps a PDF at 10 MB", async () => {
		expect((await presign("a.pdf", 20 * 1024 * 1024)).status).toBe(400);
	});

	it("derives the kind on the server, whatever the client sends", async () => {
		const key = (await presign("site.mp4", 1000)).data.key;
		const saved = await req(team.staffUser.id, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			accomplishments: LONG,
			attachments: [
				{ name: "site.mp4", size: 1000, type: "video/mp4", key, kind: "image" },
			],
		});
		expect(saved.status).toBe(200);
		expect(saved.data.attachments[0].kind).toBe("video");
	});

	it("writes capturedAt, place and flags after submit, keeps them across an edit, and leaves a file with no metadata alone", async () => {
		const key = (await presign("p.jpg", 1000)).data.key;
		const plain = (await presign("q.jpg", 1000)).data.key;
		const att = [
			{ name: "p.jpg", size: 1000, type: "image/jpeg", key },
			{ name: "q.jpg", size: 1000, type: "image/jpeg", key: plain },
		];
		const saved = await req(team.staffUser.id, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			accomplishments: LONG,
			location: { ...LAGOS, accuracy: 10 },
			attachments: att,
		});
		const id = Number(saved.data.id);
		expect(
			(await req(team.staffUser.id, "POST", `/reports/${id}/submit`)).status,
		).toBe(200);

		vi.spyOn(StorageService.getInstance(), "getRange").mockResolvedValue(
			new Uint8Array([1]),
		);
		vi.mocked(exifr.parse).mockResolvedValueOnce({
			DateTimeOriginal: new Date("2026-10-20T10:00:00Z"),
		});
		vi.mocked(exifr.gps).mockResolvedValueOnce({
			latitude: 6.6018,
			longitude: 3.3515,
		});
		await runMediaMeta(id, key);
		vi.mocked(exifr.parse).mockResolvedValueOnce(undefined);
		vi.mocked(exifr.gps).mockResolvedValueOnce(undefined as never);
		await runMediaMeta(id, plain);

		const read = await req(team.staffUser.id, "GET", `/reports/${id}`);
		const [a, b] = read.data.attachments;
		expect(a.meta.flags.sort()).toEqual([
			"photo_far_from_report",
			"photo_older_than_report",
		]);
		expect(a.meta.gps.latitude).toBeCloseTo(6.6018);
		expect(b.meta).toBeUndefined();

		/* @info - An edit sends no meta; the server keeps what the job found. */
		const edited = await req(team.staffUser.id, "PATCH", `/reports/${id}`, {
			attachments: att,
		});
		expect(edited.status).toBe(200);
		expect(edited.data.attachments[0].meta.flags).toHaveLength(2);
	});

	it("a parse error leaves the attachment as it was", async () => {
		const key = (await presign("p.jpg", 1000)).data.key;
		const saved = await req(team.staffUser.id, "PATCH", "/reports/draft", {
			periodId: String(periodId),
			accomplishments: LONG,
			attachments: [{ name: "p.jpg", size: 1000, type: "image/jpeg", key }],
		});
		const id = Number(saved.data.id);
		await req(team.staffUser.id, "POST", `/reports/${id}/submit`);
		vi.spyOn(StorageService.getInstance(), "getRange").mockResolvedValue(
			new Uint8Array([1]),
		);
		vi.mocked(exifr.parse).mockRejectedValueOnce(new Error("bad"));
		vi.mocked(exifr.gps).mockRejectedValueOnce(new Error("bad"));
		await runMediaMeta(id, key);
		const read = await req(team.staffUser.id, "GET", `/reports/${id}`);
		expect(read.data.attachments[0].meta).toBeUndefined();
	});
});
