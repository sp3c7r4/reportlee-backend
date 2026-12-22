import { eq } from "drizzle-orm";
import exifr from "exifr";
import { getDb } from "@/db/postgres.db";
import { JobNames } from "@/enums";
import type { AttachmentMeta } from "@/modules/report/report.model";
import { reports } from "@/modules/report/report.model";
import { MediaMetaQueueService } from "@/services/queues/media-meta.queue.service";
import { StorageService } from "@/services/storage.service";

/* @info - EXIF sits in the first bytes of a photo, so 128 KB is read, never the whole file. */
const HEAD_BYTES = 128 * 1024;
export const OLDER_THAN_MS = 48 * 3600 * 1000;
export const FAR_METRES = 500;

export const metresBetween = (
	a: { latitude: number; longitude: number },
	b: { latitude: number; longitude: number },
) => {
	const rad = (n: number) => (n * Math.PI) / 180;
	const h =
		Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 +
		Math.cos(rad(a.latitude)) *
			Math.cos(rad(b.latitude)) *
			Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
	return 2 * 6371000 * Math.asin(Math.sqrt(h));
};

/** @info - Flags only ever annotate. Nothing here blocks a submit or an approval (field-reports AC3). */
export const flagsFor = (
	found: { capturedAt?: Date; gps?: { latitude: number; longitude: number } },
	report: {
		submittedAt: Date;
		location: { latitude: number; longitude: number } | null;
	},
): string[] => {
	const flags: string[] = [];
	if (
		found.capturedAt &&
		report.submittedAt.getTime() - found.capturedAt.getTime() > OLDER_THAN_MS
	)
		flags.push("photo_older_than_report");
	if (
		found.gps &&
		report.location &&
		metresBetween(found.gps, report.location) > FAR_METRES
	)
		flags.push("photo_far_from_report");
	return flags;
};

const IMAGE_KINDS = new Set(["image"]);

export const queueMediaMeta = async (
	reportId: string,
	files: { key?: string; kind?: string }[],
) => {
	for (const f of files) {
		if (!f.key || !IMAGE_KINDS.has(f.kind ?? "")) continue;
		await MediaMetaQueueService.getInstance().add(JobNames.READ_MEDIA_META, {
			reportId: Number(reportId),
			key: f.key,
			idempotencyKey: `media-meta:${reportId}:${f.key}`,
		});
	}
};

export const runMediaMeta = async (reportId: number, key: string) => {
	const head = await StorageService.getInstance().getRange(key, HEAD_BYTES);
	/* @info - A parse error leaves the attachment as it was (design D3). */
	const tags = await exifr
		.parse(Buffer.from(head), { gps: true, pick: ["DateTimeOriginal"] })
		.catch(() => null);
	const gps = await exifr.gps(Buffer.from(head)).catch(() => undefined);
	const capturedAt: Date | undefined =
		tags?.DateTimeOriginal instanceof Date &&
		!Number.isNaN(tags.DateTimeOriginal.getTime())
			? tags.DateTimeOriginal
			: undefined;
	const goodGps =
		gps && Number.isFinite(gps.latitude) && Number.isFinite(gps.longitude)
			? gps
			: undefined;
	const found = { capturedAt, gps: goodGps };
	if (!found.capturedAt && !found.gps) return;
	await getDb().transaction(async (tx) => {
		const [row] = await tx
			.select()
			.from(reports)
			.where(eq(reports.id, reportId))
			.for("update");
		if (!row?.submittedAt) return;
		const meta: AttachmentMeta = {
			...(capturedAt && { capturedAt: capturedAt.toISOString() }),
			...(goodGps && { gps: goodGps }),
			flags: flagsFor(found, {
				submittedAt: row.submittedAt,
				location: row.location,
			}),
		};
		await tx
			.update(reports)
			.set({
				attachments: row.attachments.map((a) =>
					a.key === key ? { ...a, meta } : a,
				),
			})
			.where(eq(reports.id, reportId));
	});
};
