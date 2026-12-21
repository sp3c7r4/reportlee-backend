export enum QueueNames {
	EMAIL = "email",
	EXPORT = "export",
	MEDIA_META = "media-meta",
	SUMMARY = "summary",
}

export enum JobNames {
	SEND_EMAIL = "send-email-job",
	BUILD_EXPORT = "build-export-job",
	READ_MEDIA_META = "read-media-meta-job",
	BUILD_SUMMARY = "build-summary-job",
	SUMMARY_TICK = "summary-tick-job",
}

/** @info - One name per Handlebars template under src/emails. */
export enum EmailJobNames {
	WELCOME = "welcome",
	RESET_PASSWORD = "reset-password",
	VERIFY_OTP = "verify-otp",
	INVITATION = "invitation",
	RECORD_SHARE = "record-share",
}
