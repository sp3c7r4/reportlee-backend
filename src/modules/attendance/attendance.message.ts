/** @info - User-facing strings. No em dash, no SQL, no stack trace. */
export const ATTENDANCE_MESSAGES = {
	PHOTO_REQUIRED: "Take a photo to continue.",
	PHOTO_INVALID: "That photo is not valid. Take it again.",
	PHOTO_TYPE: "Use a JPEG, PNG or WebP photo.",
	PHOTO_TOO_BIG: "The photo must be 5 MB or smaller.",
	LAT_INVALID: "The location is not valid.",
	LOCATION_REQUIRED:
		"Your location is required. Allow location for this site and try again.",
	DATE_INVALID: "Choose a date.",
	RANGE_INVALID: "The end date must not be before the start date.",
	NO_SPACE: "You need to be in a Space to check in.",
	ALREADY_OPEN: "You are already checked in. Check out first.",
	NOTHING_OPEN: "You are not checked in.",
	NOT_REVIEWER: "Only a Head of Space or a Workspace Admin can see attendance.",
	NOT_ADMIN: "Only a Workspace Admin can export attendance.",
	READ_ONLY: "This Workspace is read-only, so nobody can check in.",
	TIME_INVALID: "Choose a valid time.",
	TIME_REQUIRED: "Change the check in or the check out time.",
	TIME_FUTURE: "The time cannot be in the future.",
	OUT_BEFORE_IN: "Check out must not be before check in.",
	REASON_REQUIRED: "Say why, in 5 characters or more.",
	REASON_TOO_LONG: "Use 500 characters or fewer.",
	NOT_CORRECTOR: "Only a Workspace Admin can correct attendance.",
	NOT_FOUND: "Not found.",
} as const;

export const ATTENDANCE_CODES = {
	ALREADY_OPEN: "ALREADY_OPEN",
	NOTHING_OPEN: "NOTHING_OPEN",
	NOT_REVIEWER: "NOT_REVIEWER",
	NOT_ADMIN: "NOT_ADMIN",
} as const;
