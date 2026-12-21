import { FieldError } from "@/errors";
import { generateMediaKey } from "@/helpers/id-generators";
import { REPORT_MESSAGES } from "./report.message";

export const extensionOf = (filename: string) =>
	(filename.split(".").pop() ?? "").toLowerCase();

export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
const FOLDER = "report-files";

/* @info - What a report may carry. Anything else is refused before a signed link exists. */
export const ATTACHMENT_EXTENSIONS = new Set([
	"pdf",
	"png",
	"jpg",
	"jpeg",
	"webp",
	"gif",
	"doc",
	"docx",
	"xls",
	"xlsx",
	"csv",
	"txt",
	"mp4",
	"webm",
	"mov",
]);
const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
export const VIDEO_MAX_BYTES = 100 * 1024 * 1024;

export const kindOfFile = (
	filename: string,
): "image" | "video" | "document" => {
	const ext = extensionOf(filename);
	return VIDEO_EXTENSIONS.has(ext)
		? "video"
		: IMAGE_EXTENSIONS.has(ext)
			? "image"
			: "document";
};

export const maxBytesFor = (filename: string) =>
	kindOfFile(filename) === "video" ? VIDEO_MAX_BYTES : ATTACHMENT_MAX_BYTES;

/** @info - A key under the caller's own folder, so one person cannot attach another's file. */
export const reportFileKey = (userId: number, filename: string) =>
	generateMediaKey(FOLDER, extensionOf(filename), String(userId));

const ownPrefix = (userId: number) => `reportlee/${FOLDER}/${userId}/`;

export const ownedKey = (userId: number, key: string) => {
	if (!key.startsWith(ownPrefix(userId)) || key.includes(".."))
		throw new FieldError({ attachments: REPORT_MESSAGES.ATTACHMENT_INVALID });
	return key;
};
