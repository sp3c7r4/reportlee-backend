import { env } from "./env";

export const config = {
	env: env.NODE_ENV,

	jwt: {
		privateKey: env.JWT_PRIVATE_KEY,
		publicKey: env.JWT_PUBLIC_KEY,
		expiresIn: env.JWT_EXPIRES_IN,
		issuer: env.JWT_ISSUER,
	},

	db: {
		uri: env.POSTGRES_URI,
	},

	redis: {
		uri: env.REDIS_URI,
		channelPrefix: env.REDIS_CHANNEL_PREFIX,
	},

	smtp: {
		host: env.SMTP_HOST ?? "",
		port: env.SMTP_PORT ?? 465,
		secure: env.SMTP_SECURE ?? true,
		user: env.SMTP_USER ?? "",
		pass: env.SMTP_PASS ?? "",
	},

	assistant: {
		deepseekApiKey: env.DEEPSEEK_API_KEY,
		provider: env.AI_PROVIDER,
		cloudflare: {
			accountId: env.CLOUDFLARE_ACCOUNT_ID,
			apiToken: env.CLOUDFLARE_API_TOKEN,
			model: env.AI_CF_MODEL,
		},
	},

	mail: {
		domain: env.MAIL_DOMAIN,
		name: env.MAIL_FROM_NAME,
		ses: {
			region: env.SES_REGION || env.AWS_REGION,
			accessKeyId: env.SES_ACCESS_KEY_ID || env.AWS_ACCESS_KEY_ID,
			secretAccessKey: env.SES_SECRET_ACCESS_KEY || env.AWS_SECRET_ACCESS_KEY,
		},
		logoUrl: env.MAIL_LOGO_URL,
		provider: env.MAIL_PROVIDER,
	},

	aws: {
		region: env.AWS_REGION,
		accessKeyId: env.AWS_ACCESS_KEY_ID,
		secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
		s3Bucket: env.AWS_S3_BUCKET,
		s3Endpoint: env.AWS_S3_ENDPOINT,
		/* @info - Normalised to "" or "folder/", so callers just concatenate. */
		s3KeyPrefix: env.AWS_S3_KEY_PREFIX.replace(/^\/+|\/+$/g, "").replace(
			/(.+)/,
			"$1/",
		),
		resend: {
			apiKey: env.RESEND_API_KEY ?? "",
			domain: env.RESEND_DOMAIN ?? env.MAIL_DOMAIN,
		},
	},

	cdn: {
		url: env.CDN_URL,
	},

	server: {
		hostname: env.HOSTNAME,
		port: env.PORT,
		serverDomain: env.SERVER_DOMAIN,
		rootDomain: env.ROOT_DOMAIN,
		origins: env.ORIGINS,
	},
	queueDashboard: {
		user: env.QUEUE_DASHBOARD_USER,
		password: env.QUEUE_DASHBOARD_PASSWORD,
	},

	frontendUrl: env.FRONTEND_URL,

	/* @info - Read at send time, so a test can switch it. */
	decisionEmailsEnabled: env.DECISION_EMAILS_ENABLED,

	encryption: {
		key: env.ENCRYPTION_KEY,
	},

	getEnvUrl: () =>
		config.env === "development"
			? `http://127.0.0.1:${config.server.port}`
			: `https://${config.server.serverDomain}`,
};
