import { BaseQueueService } from "@/bases/services/base.queue.service";
import { QueueNames } from "@/enums";

export interface SummaryJobData {
	summaryId?: number;
	idempotencyKey?: string;
}

export class SummaryQueueService extends BaseQueueService<SummaryJobData> {
	private static instance: SummaryQueueService;

	private constructor() {
		super({
			queueName: QueueNames.SUMMARY,
			alias: "SummaryQueue",
			args: { attempts: 2, backoff: { type: "exponential", delay: 10_000 } },
		});
	}

	static getInstance(): SummaryQueueService {
		if (!this.instance) this.instance = new SummaryQueueService();
		return this.instance;
	}
}
