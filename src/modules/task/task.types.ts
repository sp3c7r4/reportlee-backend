/** @info - No imports here on purpose: the report model reads this type, so it must not reach back into the task model. */
export type ReportTaskSnapshot = {
	id: string;
	title: string;
	status: "todo" | "doing" | "done";
	priority: "low" | "medium" | "high" | "critical";
	dueAt: string;
	assignedByName: string;
};
