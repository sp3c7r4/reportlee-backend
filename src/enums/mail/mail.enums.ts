/** @info - One value per Handlebars template directory under src/emails. Adding a
 * template means adding a folder and a member here. */
export enum EmailTemplates {
	WELCOME = "welcome",
	VERIFY_OTP = "verify-otp",
	RESET_PASSWORD = "reset-password",
	INVITATION = "invitation",
	RECORD_SHARE = "record-share",
}
