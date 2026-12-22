ALTER TABLE "workspace" ADD COLUMN "holedoWorkspaceId" bigint;--> statement-breakpoint
ALTER TABLE "workspace" ADD CONSTRAINT "workspace_holedoWorkspaceId_unique" UNIQUE("holedoWorkspaceId");--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "holedoCheckedAt" timestamp;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "holedoConfirmedAt" timestamp;
