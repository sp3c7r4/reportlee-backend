/** @info - User-facing strings. No em dash. */
export const BLOG_MESSAGES = {
	NOT_FOUND: "Not found.",
	SLUG_TAKEN: "That address is taken.",
	SLUG_LOCKED: "This address cannot change after publishing.",
	VERSION: "This post changed since you opened it.",
	TITLE_NEEDED: "Add a title.",
	BODY_NEEDED: "Write something in the post.",
	SLUG_NEEDED: "Add an address for the post.",
	COVER_TYPE: "Use a PNG, JPEG or WebP image.",
	COVER_SIZE: "The cover must be 5 MB or smaller.",
	COVER_INVALID: "That cover is not valid. Upload it again.",
	RATE_LIMITED: "Too many requests. Wait a minute and try again.",
} as const;
