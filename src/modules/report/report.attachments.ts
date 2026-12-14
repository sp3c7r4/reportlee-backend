import { FieldError } from "@/errors";
import { generateMediaKey } from "@/helpers/id-generators";
import { REPORT_MESSAGES } from "./report.message";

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
]);

export const extensionOf = (filename: string) =>
	(filename.split(".").pop() ?? "").toLowerCase();

/** @info - A key under the caller's own folder, so one person cannot attach another's file. */
export const reportFileKey = (userId: number, filename: string) =>
	generateMediaKey(FOLDER, extensionOf(filename), String(userId));

const ownPrefix = (userId: number) => `reportlee/${FOLDER}/${userId}/`;

export const ownedKey = (userId: number, key: string) => {
	if (!key.startsWith(ownPrefix(userId)) || key.includes(".."))
		throw new FieldError({ attachments: REPORT_MESSAGES.ATTACHMENT_INVALID });
	return key;
};
