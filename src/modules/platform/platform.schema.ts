import { z } from "zod";

export const adminLoginSchema = z.object({
	email: z.string("Enter your email.").trim().min(3).max(254),
	password: z.string("Enter your password.").min(1).max(200),
});

export const adminVerifySchema = z.object({
	challengeToken: z.string().min(16).max(128),
	code: z.string("Enter the code.").regex(/^\d{6}$/, "Enter the 6 digit code."),
});

export const refreshSchema = z.object({ refreshToken: z.string().min(10) });

export const grantSchema = z.object({
	email: z.string("Enter an email.").trim().min(3).max(254),
});

export const operatorParamSchema = z.object({
	userId: z.string().regex(/^\d+$/),
});

export const auditQuerySchema = z.object({
	cursor: z.string().regex(/^\d+$/).optional(),
	limit: z.coerce.number().int().min(1).max(100).optional(),
});
