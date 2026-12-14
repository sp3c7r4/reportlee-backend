import { BaseQueueService } from "@/bases/services/base.queue.service";
import { QueueNames } from "@/enums";

export interface ExportJobData {
	exportId: string;
	idempotencyKey?: string;
}

export class ExportQueueService extends BaseQueueService<ExportJobData> {
	private static instance: ExportQueueService;

	private constructor() {
		super({
			queueName: QueueNames.EXPORT,
			alias: "ExportQueue",
			/* @info - One retry: a failed build usually means a real problem the next try repeats. */
			args: { attempts: 2, backoff: { type: "exponential", delay: 5000 } },
		});
	}

	static getInstance(): ExportQueueService {
		if (!this.instance) this.instance = new ExportQueueService();
		return this.instance;
	}
}
