/**
 * Grants the platform (operator) role to an EXISTING account, by email.
 *
 *   npm run grant:operator -- person@example.com
 *   npm run grant:operator -- person@example.com --confirm-production
 *
 * It is the only way to create the first operator: no screen or public route can. It prints the
 * environment and database host (never a connection string), refuses production unless
 * `--confirm-production` is passed, and changes nothing when the email has no account.
 */
import { Pool } from "pg";
import { config } from "@/config";

const email = process.argv[2]?.trim().toLowerCase();
const confirmed = process.argv.includes("--confirm-production");

const main = async () => {
	if (!email || email.startsWith("--")) {
		console.error("Usage: grant-platform-admin <email> [--confirm-production]");
		process.exit(1);
	}
	const host = new URL(config.db.uri).hostname;
	console.log(`NODE_ENV=${config.env} database host=${host}`);
	if (config.env === "production" && !confirmed) {
		console.error(
			"Refusing: this is production. Pass --confirm-production to proceed.",
		);
		process.exit(1);
	}

	const pool = new Pool({ connectionString: config.db.uri });
	try {
		const user = await pool.query(
			"select id from users where email = $1 and deleted_at is null",
			[email],
		);
		if (user.rowCount === 0) {
			console.error("No account with that email. Nothing changed.");
			process.exit(1);
		}
		const userId = user.rows[0].id as number;
		const inserted = await pool.query(
			"insert into user_roles (user_id, role) values ($1, 'admin') on conflict do nothing returning id",
			[userId],
		);
		if (inserted.rowCount === 0) {
			console.log("Already an operator. Nothing changed.");
			return;
		}
		await pool.query(
			"insert into platform_audit_logs (action, target_type, target_id) values ('operator.granted', 'user', $1)",
			[String(userId)],
		);
		console.log("Granted. One audit line written.");
	} finally {
		await pool.end();
	}
};

main().catch((error) => {
	console.error(error instanceof Error ? error.message : "Failed.");
	process.exit(1);
});
