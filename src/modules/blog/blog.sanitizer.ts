import sanitizeHtml from "sanitize-html";
import { config } from "@/config";

export const MAX_BODY = 200_000;
const SAFE_HREF = /^(https?:|mailto:)/i;

/**
 * @info - Images may only come from the app's own CDN, so a post cannot hotlink a tracker. Compared as
 * a parsed origin plus a path prefix, never as a string prefix: `https://cdn.x.com.evil.com/a.png` is not
 * under `https://cdn.x.com`. With no CDN configured every image is dropped (fail closed).
 */
export const isCdnImage = (src: string, cdn: string = config.cdn.url) => {
	if (!cdn) return false;
	try {
		const base = new URL(cdn);
		const url = new URL(src);
		const root = base.pathname.endsWith("/")
			? base.pathname
			: `${base.pathname}/`;
		return (
			(url.protocol === "https:" || url.protocol === "http:") &&
			url.origin === base.origin &&
			url.pathname.startsWith(root) &&
			!url.pathname.split("/").includes("..")
		);
	} catch {
		return false;
	}
};

/**
 * @info - Allow-list sanitiser for blog bodies (blog-cms D2). Same shape as the report one, plus
 * headings, images from the CDN, and figures. External links get `rel="noopener noreferrer"`.
 * Scripts, handlers, iframes, forms and `javascript:` are discarded.
 */
const options = (): sanitizeHtml.IOptions => ({
	allowedTags: [
		"p",
		"br",
		"strong",
		"b",
		"em",
		"i",
		"u",
		"s",
		"code",
		"pre",
		"blockquote",
		"ul",
		"ol",
		"li",
		"h1",
		"h2",
		"h3",
		"h4",
		"hr",
		"a",
		"img",
		"figure",
		"figcaption",
	],
	allowedAttributes: {
		a: ["href", "target", "rel"],
		img: ["src", "alt"],
	},
	allowedSchemes: ["http", "https", "mailto"],
	allowedSchemesAppliedToAttributes: ["href", "src"],
	allowProtocolRelative: false,
	disallowedTagsMode: "discard",
	nonTextTags: ["script", "style", "textarea", "option"],
	exclusiveFilter: (frame) =>
		frame.tag === "img" && !isCdnImage(frame.attribs.src ?? ""),
	transformTags: {
		a: (tagName, attribs) => ({
			tagName,
			attribs: {
				...(attribs.href !== undefined &&
					SAFE_HREF.test(attribs.href) && { href: attribs.href }),
				target: "_blank",
				rel: "noopener noreferrer",
			},
		}),
	},
});

export const sanitizeBlogHtml = (html: string) => sanitizeHtml(html, options());

/** @info - Plain text of a sanitized body, for the reading time and the "has a body" check. */
export const textOf = (html: string) =>
	sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
		.replace(/&[a-z#0-9]+;/gi, " ")
		.replace(/\s+/g, " ")
		.trim();

export const readingMinutes = (html: string) =>
	Math.max(1, Math.ceil(textOf(html).split(" ").filter(Boolean).length / 220));
