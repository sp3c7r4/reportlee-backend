import { getConnInfo } from "@hono/node-server/conninfo";
import type { MiddlewareHandler } from "hono";
import { basicAuth } from "hono/basic-auth";

interface QueueDashboardOptions {
	nodeEnv: string;
	user: string;
	password?: string;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * @info - Guard for the BullMQ dashboard, which can retry or delete jobs and shows
 * job data (recipient emails). With a password it is behind basic auth in every
 * environment. Without one it exists only in development, and there it answers only
 * a connection from this machine: another host on the network gets 401, and so does a
 * request whose address cannot be read (fail closed). Anywhere else it returns null
 * and the caller must not mount the route.
 */
export const queueDashboardGuard = ({
	nodeEnv,
	user,
	password,
}: QueueDashboardOptions): MiddlewareHandler | null => {
	if (password) return basicAuth({ username: user, password });
	if (nodeEnv === "development") {
		return async (c, next) => {
			let address: string | undefined;
			try {
				address = getConnInfo(c).remote.address;
			} catch {
				address = undefined;
			}
			if (!address || !LOOPBACK.has(address)) {
				return c.text("Unauthorized", 401);
			}
			await next();
		};
	}
	return null;
};
