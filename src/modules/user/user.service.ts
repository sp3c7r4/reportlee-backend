import { eq } from "drizzle-orm";
import { getReader } from "@/db/postgres.db";
import { user_roles, users } from "@/db/postgres.schema";
import { CodedForbiddenError } from "@/errors";
import {
	generateAuthenticatedData,
	sanitizeUser,
} from "@/helpers/auth/auth.helpers";
import {
	throwBadRequestError,
	throwNotFoundError,
	throwUnauthorizedError,
} from "@/helpers/errors";
import { withPresignedUrl } from "@/helpers/storage.helper";
import type { IAuthData } from "@/interfaces";
import { UserRepository } from "@/modules/user/user.repository";
import { UserRoleRepository } from "@/modules/user/user-role.repository";
import {
	EMAIL_NOT_VERIFIED_CODE,
	WORKSPACE_MESSAGES,
} from "@/modules/workspace/workspace.message";
import { CacheService } from "@/services/cache.service";
import { EncryptionService } from "@/services/encryption.service";
import { logger } from "@/utils";
import { SessionRegistryService } from "./session-registry.service";
import { USER_MESSAGES } from "./user.message";

export class UserService {
	private static instance: UserService;

	private readonly userRepo = UserRepository.getInstance();
	private readonly userRoleRepo = UserRoleRepository.getInstance();
	private readonly encryptionService = EncryptionService.getInstance();
	private readonly cacheService = CacheService.getInstance();

	static getInstance() {
		if (!this.instance) this.instance = new UserService();
		return this.instance;
	}

	private constructor() {}

	/**
	 * @info - D25: identity and verified state come from the user row, never from the 30 minute
	 * session snapshot. 401 for a deleted or suspended person, 403 EMAIL_NOT_VERIFIED for an
	 * unverified one. Returns the lower-cased email.
	 */
	assertVerified = async (userId: number): Promise<string> => {
		const [row] = await getReader()
			.select({
				email: users.email,
				emailVerified: users.emailVerified,
				deletedAt: users.deletedAt,
				suspendedAt: users.suspendedAt,
			})
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);
		if (!row || row.deletedAt || row.suspendedAt) {
			return throwUnauthorizedError(WORKSPACE_MESSAGES.AUTH_REQUIRED);
		}
		if (!row.emailVerified) {
			throw new CodedForbiddenError(
				WORKSPACE_MESSAGES.EMAIL_NOT_VERIFIED,
				EMAIL_NOT_VERIFIED_CODE,
			);
		}
		return row.email.toLowerCase();
	};

	/** @info - Admin-only (route guard). One role per user; see replaceRoleGuarded. */
	changeRole = async (targetId: number, role: string) => {
		const target = await this.userRepo.findById(targetId);
		if (!target) throwNotFoundError(USER_MESSAGES.USER_NOT_FOUND);

		const current = (
			await this.userRoleRepo.findMany(eq(user_roles.userId, targetId))
		).map((r) => r.role as string);

		if (current.length === 1 && current[0] === role) {
			return {
				id: targetId,
				roles: [role],
				previousRoles: current,
				changed: false,
			};
		}

		const result = await this.userRoleRepo.replaceRoleGuarded(targetId, role);
		if (!result.ok) return throwBadRequestError(USER_MESSAGES.LAST_ADMIN);

		/* @info - Guards read user_roles on every call, so enforcement is already
		 * correct. The cached session only carries display data: never fail the
		 * request because Redis is unavailable. */
		try {
			await SessionRegistryService.getInstance().setRolesForUser(targetId, [
				role,
			]);
		} catch (error) {
			logger.error(
				`Role cache refresh failed for user ${targetId}: ${(error as Error).message}`,
			);
		}

		return {
			id: targetId,
			roles: [role],
			previousRoles: result.previous,
			changed: true,
		};
	};

	profile = async (authData: IAuthData) => {
		const user = await this.userRepo.findById(Number(authData.id));
		if (!user) throwNotFoundError("User not found.");

		const roles = await this.userRoleRepo.findMany(
			eq(user_roles.userId, Number(authData.id)),
		);

		return withPresignedUrl<any>(
			{
				...sanitizeUser(user as Record<string, any>),
				roles: roles.map((r) => r.role),
			},
			"avatarUrl",
		);
	};

	update = async (authData: IAuthData, data: Record<string, any>) => {
		const userId = Number(authData.id);
		const user = await this.userRepo.findById(userId);
		if (!user) throwNotFoundError("User not found.");

		const updates: Record<string, any> = {};

		if (data.firstName !== undefined) updates.firstName = data.firstName;
		if (data.lastName !== undefined) updates.lastName = data.lastName;
		if (data.phone !== undefined) updates.phone = data.phone;
		if (data.bio !== undefined) updates.bio = data.bio;
		if (data.title !== undefined) updates.title = data.title;
		if (data.preferences !== undefined) {
			const existing = (user as any).preferences ?? {};
			/* @info - Two levels: sending one switch must not wipe the others in its group. */
			const merged = { ...existing, ...data.preferences };
			for (const group of ["notifications", "categories"] as const) {
				if (data.preferences[group]) {
					merged[group] = { ...existing[group], ...data.preferences[group] };
				}
			}
			updates.preferences = merged;
		}

		const updated = await this.userRepo.update(userId, updates as any);

		const roles = await this.userRoleRepo.findMany(
			eq(user_roles.userId, userId),
		);

		return withPresignedUrl<any>(
			{
				...sanitizeUser(updated as Record<string, any>),
				roles: roles.map((r) => r.role),
			},
			"avatarUrl",
		);
	};

	onboard = async (authData: IAuthData, data: Record<string, any>) => {
		const userId = Number(authData.id);

		const user = await this.userRepo.findById(userId);
		if (!user) throwNotFoundError("User not found.");
		if (user!.onboarded) throwBadRequestError("User already onboarded.");

		const userRoles = await this.userRoleRepo.findMany(
			eq(user_roles.userId, userId),
		);
		const primaryRole = userRoles[0]?.role;
		if (!primaryRole)
			throwBadRequestError("No role assigned. Please select a role first.");

		/* Merge notification preferences */
		const existingPrefs = ((user as any).preferences ?? {}) as Record<
			string,
			any
		>;
		if (data.notifications) {
			existingPrefs.notifications = {
				...existingPrefs.notifications,
				...data.notifications,
			};
		}

		/* Common updates */
		const userUpdates: Record<string, any> = {
			onboarded: true,
			preferences: existingPrefs,
		};
		if (data.avatarUrl) userUpdates.avatarUrl = data.avatarUrl;
		if (data.bio !== undefined) userUpdates.bio = data.bio;
		/* @info - Clamped, not validated: /user/onboard reads raw formData with no
		 *         zod schema, so an over-long title would otherwise reach a
		 *         VARCHAR(120) column and fail the whole signup. */
		if (data.title !== undefined)
			userUpdates.title = String(data.title).slice(0, 120);

		await this.userRepo.update(userId, userUpdates as any);

		const updatedUser = await this.userRepo.findById(userId);
		const roles = await this.userRoleRepo.findMany(
			eq(user_roles.userId, userId),
		);

		return withPresignedUrl<any>(
			{
				...sanitizeUser(updatedUser as Record<string, any>),
				roles: roles.map((r) => r.role),
			},
			"avatarUrl",
		);
	};

	updateAvatar = async (authData: IAuthData, avatarKey: string) => {
		const userId = Number(authData.id);
		const updated = await this.userRepo.update(userId, {
			avatarUrl: avatarKey,
		} as any);
		if (!updated) throwNotFoundError("User not found.");

		/* Update cached session so avatar is reflected immediately */
		await this.cacheService.set(
			authData.authId,
			generateAuthenticatedData(updated as Record<string, any>),
			1800,
		);

		return withPresignedUrl<any>(
			sanitizeUser(updated as Record<string, any>),
			"avatarUrl",
		);
	};

	updatePassword = async (
		authData: IAuthData,
		currentPassword: string,
		newPassword: string,
	) => {
		const userId = Number(authData.id);
		const user = await this.userRepo.findById(userId);
		if (!user) throwNotFoundError("User not found.");

		const isValid = await this.encryptionService.compare(
			currentPassword,
			(user as any).passwordHash!,
		);
		if (!isValid) throwBadRequestError("Current password is incorrect.");

		const newHash = await this.encryptionService.hash(newPassword);
		await this.userRepo.update(userId, { passwordHash: newHash } as any);

		/* Preserve current session, kill all other auth + refresh entries */
		await this.invalidateOtherTokens(authData);
	};

	/** @info - Admin user actions: suspend / unsuspend / delete / restore.
	 * Suspension + deletion invalidate the user's sessions immediately. */
	adminAction = async (userId: number, action: string) => {
		/* @info - includeDeleted: restore must see soft-deleted users */
		const user = await this.userRepo.findById(userId, { includeDeleted: true });
		if (!user) throwNotFoundError("User not found.");

		if (action === "suspend") {
			await this.userRepo.update(userId, { suspendedAt: new Date() } as any);
		} else if (action === "unsuspend") {
			await this.userRepo.update(userId, { suspendedAt: null } as any);
		} else if (action === "delete") {
			await this.userRepo.update(userId, { deletedAt: new Date() } as any);
		} else if (action === "restore") {
			await this.userRepo.update(
				userId,
				{ deletedAt: null, suspendedAt: null } as any,
				{
					includeDeleted: true,
				},
			);
		} else {
			throwBadRequestError("Unknown action");
		}

		if (action === "suspend") {
			await this.invalidateAllTokens(userId);
			/* @info - Marker lets the auth middleware tell a suspended user
			 * apart from a logged-out one (their session is already dead). */
			await this.cacheService.redis.set(
				`suspended:${userId}`,
				"1",
				"EX",
				7 * 24 * 60 * 60,
			);
		} else if (action === "delete") {
			await this.invalidateAllTokens(userId);
		} else if (action === "unsuspend" || action === "restore") {
			await this.cacheService.redis.del(`suspended:${userId}`);
		}

		return this.userRepo.findById(userId);
	};

	deleteAccount = async (authData: IAuthData) => {
		const userId = Number(authData.id);
		const updated = await this.userRepo.update(userId, {
			deletedAt: new Date(),
		} as any);
		if (!updated) throwNotFoundError("User not found.");

		await this.cacheService.delete(authData.authId);
		await this.invalidateAllTokens(authData.id);
	};

	private invalidateAllTokens = async (userId: string | number) => {
		const patterns = [`refresh:${userId}-*`, `auth:${userId}-*`];
		for (const pattern of patterns) {
			let cursor = "0";
			do {
				const [nextCursor, keys] = await this.cacheService.redis.scan(
					cursor,
					"MATCH",
					pattern,
					"COUNT",
					100,
				);
				cursor = nextCursor;
				if (keys.length > 0) await this.cacheService.redis.del(...keys);
			} while (cursor !== "0");
		}
	};

	private invalidateOtherTokens = async (authData: IAuthData) => {
		const userId = authData.id;
		const currentAuthKey = authData.authId;

		/* Kill other auth sessions */
		const authPattern = `auth:${userId}-*`;
		let cursor = "0";
		do {
			const [nextCursor, keys] = await this.cacheService.redis.scan(
				cursor,
				"MATCH",
				authPattern,
				"COUNT",
				100,
			);
			cursor = nextCursor;
			const toDelete = keys.filter((k) => k !== currentAuthKey);
			if (toDelete.length > 0) await this.cacheService.redis.del(...toDelete);
		} while (cursor !== "0");

		/* Kill other refresh tokens — skip the one whose value === current authKey */
		const refreshPattern = `refresh:${userId}-*`;
		cursor = "0";
		do {
			const [nextCursor, keys] = await this.cacheService.redis.scan(
				cursor,
				"MATCH",
				refreshPattern,
				"COUNT",
				100,
			);
			cursor = nextCursor;
			for (const key of keys) {
				const value = await this.cacheService.redis.get(key);
				if (value !== currentAuthKey) {
					await this.cacheService.redis.del(key);
				}
			}
		} while (cursor !== "0");
	};
}
