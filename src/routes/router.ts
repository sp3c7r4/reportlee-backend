import { Hono } from "hono";
import { healthCheck } from "@/helpers";
import { assistantRouter } from "@/modules/assistant";
import { attendanceRouter } from "@/modules/attendance";
import { auditRouter } from "@/modules/audit";
import { authRouter } from "@/modules/auth";
import { blogRouter } from "@/modules/blog";
import { commentRouter } from "@/modules/comment";
import { exportRouter } from "@/modules/export";
import {
	invitationRouter,
	workspaceInvitationRouter,
} from "@/modules/invitation";
import { meRouter } from "@/modules/me";
import { memberRouter } from "@/modules/membership";
import { notificationRouter } from "@/modules/notifications";
import { platformRouter } from "@/modules/platform";
import { reportRouter, workspaceReportRouter } from "@/modules/report";
import { periodRouter, scheduleRouter } from "@/modules/schedule";
import { searchRouter } from "@/modules/search";
import { spaceRouter } from "@/modules/space";
import { stockRouter } from "@/modules/stock";
import { summaryRouter } from "@/modules/summary";
import { reportTaskRouter, taskRouter } from "@/modules/task";
import { uploadRouter } from "@/modules/upload";
import { userRouter } from "@/modules/user/user.routes";
import { workspaceRouter } from "@/modules/workspace";

/**
 * @info - Every versioned route hangs off this one router, mounted at /api/v1.
 * A new module adds one line here and nothing else in the app changes.
 */
export const router = new Hono();

router.get("/", healthCheck);

router.route("/auth", authRouter);
router.route("/user", userRouter);
router.route("/notifications", notificationRouter);
router.route("/upload", uploadRouter);
router.route("/me", meRouter);
router.route("/workspaces", workspaceRouter);
router.route("/workspaces/:wsId/spaces", spaceRouter);
router.route("/workspaces/:wsId/reports", workspaceReportRouter);
router.route("/workspaces/:wsId/members", memberRouter);
router.route("/workspaces/:wsId/invitations", workspaceInvitationRouter);
router.route("/invitations", invitationRouter);
router.route("/workspaces/:wsId/schedule", scheduleRouter);
router.route("/workspaces/:wsId/audit", auditRouter);
router.route("/workspaces/:wsId/exports", exportRouter);
router.route("/workspaces/:wsId/attendance", attendanceRouter);
router.route("/workspaces/:wsId/summaries", summaryRouter);
router.route("/workspaces/:wsId", stockRouter);
router.route("/workspaces/:wsId/search", searchRouter);
router.route("/reporting-periods", periodRouter);
router.route("/reports/:id/comments", commentRouter);
router.route("/reports/:id/tasks", reportTaskRouter);
router.route("/tasks", taskRouter);
router.route("/reports", reportRouter);
router.route("/assistant", assistantRouter);
router.route("/admin", platformRouter);
router.route("/blog", blogRouter);
