import type { Context, Next } from "hono";

export const healthCheck = (c: Context) => {
	/* @info - The envelope, with `message` kept at the top level too so an uptime monitor reading it keeps working. */
	const message = "Hello! API is active!👋";
	return c.json({
		timestamp: new Date().toISOString(),
		status: 200,
		success: true,
		data: { message, version: "1.0.0" },
		message,
	});
};

export const serviceHealthCheck = (serviceName: string) => {
	return (c: Context, _: Next) => {
		const message = `${serviceName} is healthy!`;
		return c.json({
			timestamp: new Date().toISOString(),
			status: 200,
			success: true,
			data: { message },
			message,
		});
	};
	// next();
};
