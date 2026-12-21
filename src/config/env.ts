import { config } from "@dotenvx/dotenvx";
import { ZodError, z } from "zod";

const getEnvFile = () => `.env.${process.env.NODE_ENV || "development"}`;
const envFile = getEnvFile();

config({ path: envFile, override: true });

/**
 * @info - Every variable the app reads. Parsed once, at boot: a missing value stops
 * the process here, with a line per problem, rather than surfacing as an undefined
 * halfway through a request.
 */
export const EnvSchema = z
	.object({
		NODE_ENV: z.enum(["development", "production", "staging", "test"]),

		PORT: z.coerce.number().default(5000),
		HOSTNAME: z.string().default("0.0.0.0"),
		SERVER_DOMAIN: z.string().default("localhost"),
		ROOT_DOMAIN: z.string().default("http://localhost:3000"),
		FRONTEND_URL: z.string().default("http://localhost:3000"),
		ORIGINS: z
			.string()
			.default('["http://localhost:3000"]')
			.transform((value) => {
				const parsed = JSON.parse(value);
				if (!Array.isArray(parsed)) throw new Error("ORIGINS must be an array");
				return parsed as string[];
			}),

		POSTGRES_URI: z.string(),
		REDIS_URI: z.string(),
		/* @info - Prefixes Redis pub/sub channels. Pub/sub is NOT scoped by Redis db
		 * index, so two environments sharing one Redis would cross-talk on identical
		 * channel names. Production leaves this empty. */
		REDIS_CHANNEL_PREFIX: z.string().default(""),

		JWT_PRIVATE_KEY: z.string(),
		JWT_PUBLIC_KEY: z.string(),
		JWT_EXPIRES_IN: z.string().default("15m"),
		JWT_ISSUER: z.string().default("api"),

		/* @info - 32-byte key, hex or base64, for the at-rest encryption of values the
		 * database should not hold in the clear (see EncryptionService). */
		ENCRYPTION_KEY: z.string(),

		/* @info - Mail. MAIL_PROVIDER picks the transport (ses, resend or smtp); all sets of
		 * credentials can sit in the environment so switching is one value and a restart. */
		MAIL_PROVIDER: z.enum(["ses", "resend", "smtp"]).default("resend"),
		MAIL_DOMAIN: z.string(),
		MAIL_FROM_NAME: z.string().default("My App"),
		/* @info - Absolute URL of the mark every email header shows. Empty means the
		 * header renders without an image rather than with a broken one. */
		MAIL_LOGO_URL: z.string().default(""),
		/* @info - SES credentials, separate from the S3 ones because the sending identity can
		 * live in another AWS account. Each falls back to its AWS_* twin when unset. */
		SES_REGION: z.string().optional(),
		SES_ACCESS_KEY_ID: z.string().optional(),
		SES_SECRET_ACCESS_KEY: z.string().optional(),
		RESEND_API_KEY: z.string().optional(),
		RESEND_DOMAIN: z.string().optional(),
		/* @info - Required only when MAIL_PROVIDER=smtp (checked below). Empty strings
		 * count as unset so the blank names in .env.example boot. Gmail: smtp.gmail.com,
		 * 465, true, and an app password as SMTP_PASS. */
		SMTP_HOST: z.string().optional(),
		SMTP_PORT: z.preprocess(
			(v) => (v === "" ? undefined : v),
			z.coerce.number().optional(),
		),
		SMTP_SECURE: z.preprocess(
			(v) => (v === "" ? undefined : v),
			z.stringbool().optional(),
		),
		/* @info - V8: email the author when a report is approved or rejected. "false" turns it off
		 * (stringbool, not coerce, which reads "false" as true). Empty counts as unset. */
		DECISION_EMAILS_ENABLED: z.preprocess(
			(v) => (v === "" ? undefined : v),
			z.stringbool().default(true),
		),
		SMTP_USER: z.string().optional(),
		SMTP_PASS: z.string().optional(),

		/* @info - Basic auth for the /queue dashboard. Without a password the dashboard is
		 * mounted only when NODE_ENV=development; every other environment gets no route. */
		QUEUE_DASHBOARD_USER: z.string().min(1).default("admin"),
		QUEUE_DASHBOARD_PASSWORD: z.preprocess(
			(v) => (v === "" ? undefined : v),
			z.string().min(12).optional(),
		),

		AWS_REGION: z.string().default("eu-west-1"),
		AWS_ACCESS_KEY_ID: z.string(),
		AWS_SECRET_ACCESS_KEY: z.string(),
		/* @info - The Assistant. Empty is a state, not a boot failure: an installation
		 * without a key answers 503 and the screen says so. */
		DEEPSEEK_API_KEY: z.string().default(""),
		/* @info - Which provider answers AI requests. deepseek stays the default: moving to cloudflare is a
		 * provider switch the owner approves. A wrong value stops the boot, not the first request. */
		AI_PROVIDER: z.enum(["deepseek", "cloudflare"]).default("deepseek"),
		/* @info - Cloudflare Workers AI, from outside a Worker. Empty is a state: the assistant answers
		 * "not configured" and nothing is sent anywhere else. The default is a plain instruct model; a
		 * reasoning model spends its output tokens thinking and can return no text. */
		CLOUDFLARE_ACCOUNT_ID: z.string().default(""),
		CLOUDFLARE_API_TOKEN: z.string().default(""),
		AI_CF_MODEL: z.string().default("@cf/meta/llama-3.1-8b-instruct"),

		AWS_S3_BUCKET: z.string(),
		AWS_S3_ENDPOINT: z.string().optional(),
		/* @info - Folder inside the bucket every object lives under, e.g. "staging/", so
		 * staging can share the production media bucket. Keys stored in the database stay
		 * unprefixed; only S3 sees the prefix. Pair it with CDN_URL=https://cdn.../staging/. */
		AWS_S3_KEY_PREFIX: z.string().default(""),
		CDN_URL: z.string().default(""),
	})
	.superRefine((value, ctx) => {
		/* @info - Email links are built from these two. A deployed environment that fell back to the
		 * localhost default would mail every user a dead link, so it refuses to boot instead. */
		if (value.NODE_ENV === "production" || value.NODE_ENV === "staging") {
			for (const name of ["FRONTEND_URL", "ROOT_DOMAIN"] as const) {
				if (/localhost|127\.0\.0\.1/.test(value[name])) {
					ctx.addIssue({
						code: "custom",
						path: [name],
						message: `must be the real site address in ${value.NODE_ENV}, not localhost`,
					});
				}
			}
		}
		if (value.AI_PROVIDER === "cloudflare" && value.AI_CF_MODEL.trim() === "") {
			ctx.addIssue({
				code: "custom",
				path: ["AI_CF_MODEL"],
				message: "must name a Workers AI model when AI_PROVIDER is cloudflare",
			});
		}
		if (value.MAIL_PROVIDER !== "smtp") return;
		for (const name of [
			"SMTP_HOST",
			"SMTP_PORT",
			"SMTP_SECURE",
			"SMTP_USER",
			"SMTP_PASS",
		] as const) {
			const v = value[name];
			if (v === undefined || v === "") {
				ctx.addIssue({
					code: "custom",
					path: [name],
					message: "required when MAIL_PROVIDER=smtp",
				});
			}
		}
	});

export type EnvType = z.infer<typeof EnvSchema>;

let _env: EnvType;

try {
	_env = EnvSchema.parse(process.env) as EnvType;
} catch (e) {
	if (e instanceof ZodError) {
		for (const issue of e.issues) {
			const key = issue.path.join(".");
			console.log(`❌ ${key} is missing or invalid: ${issue.message}`);
		}
	} else {
		const message = e instanceof Error ? e.message : String(e);
		console.log(`Error occurred: ${message}`);
	}
	process.exit(1);
}

export const env = _env!;

console.log("[ENV] using environment file:", envFile);
