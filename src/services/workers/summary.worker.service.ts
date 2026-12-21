import type { Job } from "bullmq";
import { BaseWorkerService } from "@/bases";
import { JobNames, QueueNames } from "@/enums";
import { SummaryService } from "@/modules/summary/summary.service";
import {
	type SummaryJobData,
	SummaryQueueService,
} from "../queues/summary.queue.service";

export class SummaryWorkerService extends BaseWorkerService<SummaryJobData> {
	private static instance: SummaryWorkerService;

	static getInstance() {
		if (!this.instance) this.instance = new SummaryWorkerService();
		return this.instance;
	}

	/* @info - One at a time: each job may call the AI provider. */
	private constructor() {
		super({
			queueName: QueueNames.SUMMARY,
			alias: "SummaryWorker",
			concurrency: 1,
		});
		/* @info - The hourly tick is a BullMQ job scheduler, so two worker processes still make one tick. */
		SummaryQueueService.getInstance()
			.getQueue()
			.upsertJobScheduler(
				"summary-tick",
				{ every: 60 * 60 * 1000 },
				{ name: JobNames.SUMMARY_TICK },
			)
			.catch(() => undefined);
	}

	protected async process(job: Job<SummaryJobData>) {
		if (job.name === JobNames.SUMMARY_TICK)
			return SummaryService.getInstance().tick(new Date());
		if (job.data.summaryId)
			await SummaryService.getInstance().run(job.data.summaryId);
	}
}
