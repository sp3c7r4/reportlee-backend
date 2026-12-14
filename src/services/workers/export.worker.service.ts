import type { Job } from "bullmq";
import { BaseWorkerService } from "@/bases";
import { QueueNames } from "@/enums";
import { ExportService } from "@/modules/export/export.service";
import type { ExportJobData } from "../queues/export.queue.service";

export class ExportWorkerService extends BaseWorkerService<ExportJobData> {
	private static instance: ExportWorkerService;

	static getInstance() {
		if (!this.instance) this.instance = new ExportWorkerService();
		return this.instance;
	}

	/* @info - One at a time: a build holds up to 25 MB in memory. */
	private constructor() {
		super({
			queueName: QueueNames.EXPORT,
			alias: "ExportWorker",
			concurrency: 1,
		});
	}

	protected async process(job: Job<ExportJobData>) {
		await ExportService.getInstance().run(job.data.exportId);
	}
}
