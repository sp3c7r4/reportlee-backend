import { BaseQueueService } from "@/bases/services/base.queue.service";
import { QueueNames } from "@/enums";

export interface MediaMetaJobData {
	reportId: number;
	key: string;
	idempotencyKey?: string;
}

export class MediaMetaQueueService extends BaseQueueService<MediaMetaJobData> {
	private static instance: MediaMetaQueueService;

	private constructor() {
		super({
			queueName: QueueNames.MEDIA_META,
			alias: "MediaMetaQueue",
			args: { attempts: 2, backoff: { type: "exponential", delay: 5000 } },
		});
	}

	static getInstance(): MediaMetaQueueService {
		if (!this.instance) this.instance = new MediaMetaQueueService();
		return this.instance;
	}
}
