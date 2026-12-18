CREATE TABLE "proposals" (
	"proposal_id" text PRIMARY KEY NOT NULL,
	"case_no" bigint NOT NULL,
	"action" text NOT NULL,
	"args" jsonb NOT NULL,
	"opened_by" text NOT NULL,
	"needs_role" text NOT NULL,
	"status" text NOT NULL,
	"blocked_reason" text,
	"target_version" text,
	"created_at" timestamp with time zone NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"execution" jsonb
);
