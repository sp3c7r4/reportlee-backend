import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import Handlebars from "handlebars";
import nodemailer from "nodemailer";
import { config } from "@/config";
import { redactEmails } from "@/helpers/log-redact.helper";
import type { EmailOptions } from "@/interfaces";
import { logger } from "@/utils";

Handlebars.registerHelper("gt", (a, b) => a > b);

export type MailProvider = "ses" | "resend" | "smtp";

/* @info - Exported so the test can pin them: the region must be the one the identity is
 * verified in, and the from-domain must belong to the provider doing the sending (Resend
 * answers 550 for a domain it has not verified, SES for an identity it does not hold). */
export const sesClientOptions = () => ({
	region: config.mail.ses.region,
	credentials: {
		accessKeyId: config.mail.ses.accessKeyId,
		secretAccessKey: config.mail.ses.secretAccessKey,
	},
});

export const mailFromDomain = (provider: MailProvider): string => {
	if (provider === "smtp") {
		return config.smtp.user.split("@")[1] || config.mail.domain;
	}
	return provider === "ses" ? config.mail.domain : config.aws.resend.domain;
};

export const mailSender = (provider: MailProvider) => ({
	name: config.mail.name,
	address:
		provider === "smtp"
			? config.smtp.user
			: `no-reply@${mailFromDomain(provider)}`,
});

export const buildTransport = (
	provider: MailProvider,
): nodemailer.Transporter => {
	if (provider === "smtp") {
		return nodemailer.createTransport({
			host: config.smtp.host,
			port: config.smtp.port,
			secure: config.smtp.secure,
			auth: { user: config.smtp.user, pass: config.smtp.pass },
		});
	}
	return provider === "ses"
		? nodemailer.createTransport({
				/* @info - nodemailer's SES transport, handed the v2 command the rest of this
				 *         project's AWS code uses. Credentials come from the environment the
				 *         way S3's client takes them. */
				// @ts-expect-error nodemailer's SES transport type omits the sesv2 shape
				SES: {
					sesClient: new SESv2Client(sesClientOptions()),
					SendEmailCommand,
				},
			})
		: nodemailer.createTransport({
				host: "smtp.resend.com",
				port: 465,
				secure: true,
				auth: {
					user: "resend",
					pass: config.aws.resend.apiKey,
				},
			});
};

export class EmailService {
	private static instance: EmailService;

	/* @info - The from-domain follows the provider, not the other way round: SES holds an
	 * identity for MAIL_DOMAIN, Resend holds a verified domain of its own. */
	private readonly provider: MailProvider = config.mail.provider;

	private readonly domain: string = mailFromDomain(this.provider);

	private readonly transporter: nodemailer.Transporter;

	private log = logger;

	private sender: { name: string; address: string } = mailSender(this.provider);

	static getInstance(): EmailService {
		if (!this.instance) {
			this.instance = new EmailService();
		}
		return this.instance;
	}

	private constructor() {
		/* @info - Resend SMTP (smtp.resend.com), SES or a generic SMTP server (Gmail), chosen by MAIL_PROVIDER. Same
		 * nodemailer contract either way; only the endpoint and credentials differ, so
		 * switching back is one environment value and a restart. */
		this.transporter = buildTransport(config.mail.provider);
	}

	private async getTemplate(template: string): Promise<string> {
		/* @info - dist/emails on prod (src isn't shipped), src/emails in dev.
		 *         Resolve per-file, not per-directory: a stale dist/ in dev
		 *         otherwise hides templates added since the last build. */
		const distDir = path.join(process.cwd(), "dist", "emails");
		const srcDir = path.join(process.cwd(), "src", "emails");
		const pathName = [
			path.join(distDir, template, "html.hbs"),
			path.join(srcDir, template, "html.hbs"),
		].find((candidate) => existsSync(candidate));

		if (!pathName) {
			throw new Error(`Email template ${template} not found.`);
		}
		if (
			!pathName.startsWith(distDir + path.sep) &&
			!pathName.startsWith(srcDir + path.sep)
		) {
			throw new Error(`Invalid template name: ${template}`);
		}

		return await readFile(pathName, "utf-8");
	}

	send = async (options: EmailOptions) => {
		if (!options.template) throw new Error("Email template is required.");

		const templateContent = await this.getTemplate(options.template);
		const template = Handlebars.compile(templateContent);
		/* @info - logoUrl is filled here for every template, so a caller never has to
		 * pass branding along with its own data. */
		const html = template({ logoUrl: config.mail.logoUrl, ...options.locals });

		const params: Record<string, any> = {
			/* @info - smtp ignores the identifier: Gmail rewrites From to the signed-in
			 * account, and identifier@domain would be a domain the owner may not have. */
			from:
				options.identifier && this.provider !== "smtp"
					? {
							name: config.mail.name,
							address: `${options.identifier}@${this.domain}`,
						}
					: this.sender,
			to: options.message.to,
			subject: options.message.subject,
			cc: options.message?.cc,
			bcc: options.message?.bcc,
			replyTo: options.message?.replyTo,
		};

		if (options?.bodyMode === "text") {
			params.text = options.message.text;
		} else {
			params.html = html;
		}

		try {
			/* @info - In development there is no mailbox: write the rendered template to a temp
			 * file and open it in the browser, so the OTP or invite link can be used. Outside
			 * development the transport MAIL_PROVIDER names sends it. No `open` package: the
			 * platform's own opener is enough. */
			if (config.env === "development") {
				const preview = path.join(
					tmpdir(),
					`email-preview-${options.template}-${Date.now()}.html`,
				);
				await writeFile(preview, html);
				const [cmd, args]: [string, string[]] =
					process.platform === "win32"
						? ["cmd", ["/c", "start", '""', preview]]
						: process.platform === "darwin"
							? ["open", [preview]]
							: ["xdg-open", [preview]];
				spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
				this.log.info(
					`Email preview written to ${preview} (template ${options.template})`,
				);
			} else {
				await this.transporter.sendMail(params);
				this.log.info(`Email sent (template ${options.template})`);
			}
		} catch (e) {
			/* @info - Logs the transport error and template name only, never the body, locals
			 * (OTP) or recipient. The transport message can quote the address, so it is scrubbed.
			 * Rethrown so BullMQ marks the job failed and retries it;
			 * swallowing it here made every failed send look complete and lost the email. */
			this.log.error(
				`Failed to send ${options.template} email: ${e instanceof Error ? redactEmails(e.message) : "Unknown error"}`,
			);
			throw e;
		}
	};
}
