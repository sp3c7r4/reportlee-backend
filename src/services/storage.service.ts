import {
	DeleteObjectCommand,
	type DeleteObjectCommandOutput,
	GetObjectCommand,
	type GetObjectCommandOutput,
	HeadObjectCommand,
	PutObjectCommand,
	type PutObjectCommandOutput,
	S3Client,
	type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "@/config";
import { TTL } from "@/constants";

interface UploadParams {
	key: string;
	body: Buffer | File;
	contentType: string;
	/** @info - Sent as the object's CacheControl. Absent means the bucket default. */
	cacheControl?: string;
}

interface PresignedUploadParams {
	key: string;
	contentType: string;
	expiresIn?: number;
	cacheControl?: string;
	contentLength?: number;
}

interface PresignedDownloadParams {
	key: string;
	expiresIn?: number;
	/** @info - Recordings live in their own private bucket (spec fact 9), so the caller names
	 *  it rather than a second S3 service existing for one bucket difference. */
	bucket?: string;
	/** @info - Set for a download: `attachment; filename="..."` becomes an overridable
	 *  response header on the signed GET, so the object saves instead of streaming. */
	responseContentDisposition?: string;
}

export class StorageService {
	private static instance: StorageService | null = null;
	private readonly client: S3Client;
	private readonly bucket: string;
	private readonly prefix = config.aws.s3KeyPrefix;

	/* @info - Only the media bucket is prefixed; recordings use their own bucket. */
	private k = (key: string, bucket: string = this.bucket) =>
		bucket === this.bucket ? `${this.prefix}${key}` : key;

	static getInstance(): StorageService {
		if (!StorageService.instance) {
			StorageService.instance = new StorageService();
		}
		return StorageService.instance;
	}

	private constructor() {
		const clientConfig: S3ClientConfig = {
			region: config.aws.region,
			/* @info - Newer SDKs bake a CRC32 of an empty body into a presigned PUT, so S3 rejects the real
			 * file with BadDigest. Only compute a checksum where the API requires one. */
			requestChecksumCalculation: "WHEN_REQUIRED",
			credentials: {
				accessKeyId: config.aws.accessKeyId,
				secretAccessKey: config.aws.secretAccessKey,
			},
		};

		if (config.aws.s3Endpoint) {
			clientConfig.endpoint = config.aws.s3Endpoint;
			clientConfig.forcePathStyle = true;
		}

		this.client = new S3Client(clientConfig);
		this.bucket = config.aws.s3Bucket;
	}

	upload = async ({
		key,
		body,
		contentType,
		cacheControl,
	}: UploadParams): Promise<PutObjectCommandOutput & { key: string }> => {
		const buffer =
			body instanceof File ? Buffer.from(await body.arrayBuffer()) : body;

		const command = new PutObjectCommand({
			Bucket: this.bucket,
			Key: this.k(key),
			Body: buffer,
			ContentType: contentType,
			...(cacheControl ? { CacheControl: cacheControl } : {}),
		});
		const output = await this.client.send(command);
		return { ...output, key };
	};

	generatePresignedUploadUrl = async ({
		key,
		contentType,
		expiresIn = TTL.IN_AN_HOUR,
		cacheControl,
		contentLength,
	}: PresignedUploadParams): Promise<{
		url: string;
		key: string;
		bucket: string;
	}> => {
		const command = new PutObjectCommand({
			Bucket: this.bucket,
			Key: this.k(key),
			ContentType: contentType,
			...(cacheControl ? { CacheControl: cacheControl } : {}),
			...(contentLength !== undefined ? { ContentLength: contentLength } : {}),
		});
		const url = await getSignedUrl(this.client, command, { expiresIn });
		return { url, key, bucket: this.bucket };
	};

	generatePresignedDownloadUrl = async ({
		key,
		expiresIn = TTL.IN_AN_HOUR,
		bucket = this.bucket,
		responseContentDisposition,
	}: PresignedDownloadParams): Promise<string> => {
		const command = new GetObjectCommand({
			Bucket: bucket,
			Key: this.k(key, bucket),
			...(responseContentDisposition
				? { ResponseContentDisposition: responseContentDisposition }
				: {}),
		});
		return getSignedUrl(this.client, command, { expiresIn });
	};

	get = async (key: string): Promise<GetObjectCommandOutput> => {
		const command = new GetObjectCommand({
			Bucket: this.bucket,
			Key: this.k(key),
		});
		return this.client.send(command);
	};

	/** @info - The first bytes of an object, for reading photo metadata without pulling the whole file. */
	getRange = async (key: string, bytes: number): Promise<Uint8Array> => {
		const res = await this.client.send(
			new GetObjectCommand({
				Bucket: this.bucket,
				Key: this.k(key),
				Range: `bytes=0-${bytes - 1}`,
			}),
		);
		return (await res.Body?.transformToByteArray()) ?? new Uint8Array();
	};

	/**
	 * @info - Deletes one object. The bucket defaults to the media bucket every other path
	 * uses; recordings live in their own bucket (and have their own 90-day lifecycle), so the
	 * caller passes it rather than a second service class existing for one bucket difference.
	 */
	delete = async (
		key: string,
		bucket: string = this.bucket,
	): Promise<DeleteObjectCommandOutput> => {
		const command = new DeleteObjectCommand({
			Bucket: bucket,
			Key: this.k(key, bucket),
		});
		return this.client.send(command);
	};

	exists = async (key: string): Promise<boolean> => {
		const command = new HeadObjectCommand({
			Bucket: this.bucket,
			Key: this.k(key),
		});

		return !!this.client.send(command);
	};
}
