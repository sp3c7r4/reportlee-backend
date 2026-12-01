export interface IUserPreferences {
	theme: "light" | "dark" | "system";
	locale: string;
	timezone: string;
	notifications: {
		email: boolean;
		sms: boolean;
		whatsapp: boolean;
		push: boolean;
	};
	/* @info - Per-category switches, absent until a person changes one. */
	categories?: Partial<
		Record<"decisions" | "comments" | "tasks" | "summaries", boolean>
	>;
}
