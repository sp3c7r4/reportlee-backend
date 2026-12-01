import { HTTPException } from "hono/http-exception";
import { StatusCodes } from "http-status-codes";

/** @info - A 429 that carries a stable machine code beside the message. The frontend branches on the code, never on the text. */
export class CodedRateLimitError extends HTTPException {
	readonly code: string;
	/** @info - Seconds until a retry can succeed. The error handler sends it as Retry-After. */
	readonly retryAfter?: number;

	constructor(message: string, code: string, retryAfter?: number) {
		super(StatusCodes.TOO_MANY_REQUESTS, { message });
		this.code = code;
		this.retryAfter = retryAfter;
	}
}
