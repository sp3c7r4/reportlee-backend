module.exports = {
	apps: [
		{
			name: "app-api",
			script: "./dist/server.js",
			cwd: __dirname,
			interpreter: "node",
			/* @info - cluster, not fork: two fork processes would both bind the same port and the
			 * second would crash with EADDRINUSE. */
			exec_mode: "cluster",
			instances: 2,
			kill_timeout: 10000,
			env: {
				NODE_ENV: "production",
				NODE_EXTRA_CA_CERTS: "/opt/reportlee/rds-global-bundle.pem",
			},
		},
		{
			name: "app-workers",
			script: "./dist/init.workers.js",
			cwd: __dirname,
			interpreter: "node",
			exec_mode: "fork",
			instances: 1,
			/* @info - Time to finish a running job after SIGTERM; above the 25s guard in init.workers.ts. */
			kill_timeout: 30000,
			env: {
				NODE_ENV: "production",
				NODE_EXTRA_CA_CERTS: "/opt/reportlee/rds-global-bundle.pem",
			},
		},
	],
};
