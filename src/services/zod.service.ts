import { zValidator } from "@hono/zod-validator";
import { StatusCodes } from "http-status-codes";
import type { z } from "zod";
import type { ZodIssue } from "zod/v3";
import { sendErrorResponse } from "@/helpers";
import { redactLog } from "@/helpers/log-redact.helper";
import { serviceLogger } from "@/utils";

export interface ValidateOptions {
	log?: boolean;
}

/**
 * @info This is a validation engine for Zod
 * @description - Provides middleware for validating request bodies, query parameters, and route parameters using Zod schemas.
 */
export class ZodEngine {
	private static instance: ZodEngine;

	/** @info - Utils */
	private readonly log = serviceLogger("Zod Engine");

	/** @returns {ZodEngine} */
	static getInstance(): ZodEngine {
		if (!this.instance) {
			this.instance = new ZodEngine();
		}
		return this.instance;
	}

	private constructor() {}

	/**
	 * @info - Validates the request body, params, and query
	 * @param {z.ZodSchema} schema - The schema to validate the request body, params, and query
	 * @returns {z.ZodSchema} - The validated schema
	 */
	validate = {
		body: (schema: z.ZodSchema, options?: ValidateOptions) =>
			this.validateBody(schema, options),
		params: (schema: z.ZodSchema) => this.validateParams(schema),
		query: (schema: z.ZodSchema) => this.validateQuery(schema),
		formData: (schema: z.ZodSchema) => this.validateFormData(schema),
	};

	/**
	 * @info - `quiet` keeps the request out of the logs. A route whose body holds an email, a token or
	 * a link passes `{ log: false }` (D29). Default is unchanged, so every existing route logs as before.
	 */
	private handleResult =
		(quiet = false) =>
		(result: any, c: any): Response | undefined => {
			if (!result.success) {
				const issues = JSON.parse(result.error.message);

				const errorMessages: Record<any, any> = {};
				issues.forEach((issue: ZodIssue) => {
					const { path, message } = issue;
					/* @info - A strict body reports every unknown key in one issue with an empty path. Each
					 * key is reported under its own name, so a form can show it beside the field. */
					if (issue.code === "unrecognized_keys") {
						for (const key of issue.keys) {
							errorMessages[[...path, key].join(".")] = message;
						}
						return;
					}
					errorMessages[path.join(".")] = message;
				});
				if (!quiet) console.log(issues, redactLog(result));
				return sendErrorResponse(c, errorMessages, StatusCodes.BAD_REQUEST);
			}
			/* @info - redacted: this line logged login bodies (plaintext password) and
			 * token-bearing responses until it was found in the box logs. */
			if (!quiet) {
				this.log.info(
					`Serialized result: ${JSON.stringify(redactLog(result))}`,
				);
			}
		};

	/** @private */
	private validateBody = (schema: z.ZodSchema, options?: ValidateOptions) => {
		return zValidator(
			"json",
			schema,
			this.handleResult(options?.log === false),
		);
	};

	private validateFormData = (schema: z.ZodSchema) => {
		return zValidator("form", schema, this.handleResult());
	};

	/** @private */
	private validateParams = (schema: z.ZodSchema) => {
		return zValidator("param", schema, this.handleResult());
	};

	/** @private */
	private validateQuery = (schema: z.ZodSchema) => {
		return zValidator("query", schema, this.handleResult());
	};
}
