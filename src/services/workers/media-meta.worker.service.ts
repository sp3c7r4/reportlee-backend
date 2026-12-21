import type { Job } from "bullmq";
import { BaseWorkerService } from "@/bases";
import { QueueNames } from "@/enums";
import { runMediaMeta } from "@/modules/media/media-meta.service";
import type { MediaMetaJobData } from "../queues/media-meta.queue.service";

export class MediaMetaWorkerService extends BaseWorkerService<MediaMetaJobData> {
	private static instance: MediaMetaWorkerService;

	static getInstance() {
		if (!this.instance) this.instance = new MediaMetaWorkerService();
		return this.instance;
	}

	private constructor() {
		super({
			queueName: QueueNames.MEDIA_META,
			alias: "MediaMetaWorker",
			concurrency: 2,
		});
	}

	protected async process(job: Job<MediaMetaJobData>) {
		await runMediaMeta(job.data.reportId, job.data.key);
	}
}
