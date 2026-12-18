CREATE TABLE "case_events" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "case_events_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"case_no" bigint NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cases" (
	"case_no" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cases_case_no_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"symptom" text NOT NULL,
	"reported_by" text NOT NULL,
	"acting_role" text NOT NULL,
	"status" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"prompt_version" text NOT NULL,
	"model_mode" text NOT NULL,
	"resolution" jsonb,
	"outside_role" boolean,
	"failure_reason" text,
	"turns" integer,
	"input_tokens" integer,
	"output_tokens" integer,
	"cache_read_tokens" integer,
	"cost_usd" numeric(12, 6),
	"latency_ms" integer
);
