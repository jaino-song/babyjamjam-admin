BEGIN;

CREATE TABLE IF NOT EXISTS "public"."service_record_link_bundle" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "branch_id" UUID NOT NULL,
    "client_id" INTEGER NOT NULL,
    "schedule_id" INTEGER NOT NULL,
    "schedule_incarnation_id" UUID NOT NULL,
    "employee_id" SMALLINT NOT NULL,
    "link_token" VARCHAR(47) NOT NULL,
    "access_token_hash" TEXT,
    "expected_phone_hash" TEXT NOT NULL,
    "scope_hash" TEXT NOT NULL,
    "reset_request_id" UUID,
    "active" BOOLEAN NOT NULL,
    "verified_at" TIMESTAMPTZ(6),
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "challenge_window_started_at" TIMESTAMPTZ(6),
    "locked_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "service_record_link_bundle_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "public"."service_record_link_bundle_member" (
    "bundle_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "client_id" INTEGER NOT NULL,
    "schedule_id" INTEGER NOT NULL,
    "baby_id" UUID NOT NULL,
    "employee_id" SMALLINT NOT NULL,
    "assignment_version" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    CONSTRAINT "service_record_link_bundle_member_pkey" PRIMARY KEY ("bundle_id", "case_id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_record_bundle_link_token"
    ON "public"."service_record_link_bundle" ("link_token");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_record_bundle_access_hash"
    ON "public"."service_record_link_bundle" ("access_token_hash");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_record_bundle_member_scope"
    ON "public"."service_record_link_bundle" ("branch_id", "client_id", "schedule_id", "employee_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_record_bundle_reset_request"
    ON "public"."service_record_link_bundle" ("branch_id", "client_id", "schedule_id", "employee_id", "schedule_incarnation_id", "reset_request_id");
CREATE INDEX IF NOT EXISTS "idx_record_bundle_reuse"
    ON "public"."service_record_link_bundle" ("branch_id", "client_id", "schedule_id", "employee_id", "schedule_incarnation_id", "scope_hash");
CREATE INDEX IF NOT EXISTS "idx_record_bundle_employee"
    ON "public"."service_record_link_bundle" ("branch_id", "employee_id");
CREATE INDEX IF NOT EXISTS "idx_record_bundle_member_case"
    ON "public"."service_record_link_bundle_member" ("branch_id", "client_id", "baby_id", "case_id");
CREATE INDEX IF NOT EXISTS "idx_record_bundle_member_assignment"
    ON "public"."service_record_link_bundle_member" ("branch_id", "client_id", "schedule_id", "baby_id", "employee_id", "assignment_version");
CREATE INDEX IF NOT EXISTS "idx_record_bundle_member_liveness"
    ON "public"."service_record_link_bundle_member" ("bundle_id", "revoked_at", "expires_at");

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.service_record_link_bundle'::regclass
                   AND conname = 'fk_record_bundle_client') THEN
        ALTER TABLE "public"."service_record_link_bundle" ADD CONSTRAINT "fk_record_bundle_client"
            FOREIGN KEY ("branch_id", "client_id") REFERENCES "public"."client" ("branch_id", "id")
            ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.service_record_link_bundle'::regclass
                   AND conname = 'fk_record_bundle_schedule') THEN
        ALTER TABLE "public"."service_record_link_bundle" ADD CONSTRAINT "fk_record_bundle_schedule"
            FOREIGN KEY ("branch_id", "client_id", "schedule_id") REFERENCES "public"."employee_schedule" ("branch_id", "client_id", "id")
            ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.service_record_link_bundle'::regclass
                   AND conname = 'fk_record_bundle_employee') THEN
        ALTER TABLE "public"."service_record_link_bundle" ADD CONSTRAINT "fk_record_bundle_employee"
            FOREIGN KEY ("branch_id", "employee_id") REFERENCES "public"."employee" ("branch_id", "id")
            ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.service_record_link_bundle_member'::regclass
                   AND conname = 'fk_record_bundle_member_bundle') THEN
        ALTER TABLE "public"."service_record_link_bundle_member" ADD CONSTRAINT "fk_record_bundle_member_bundle"
            FOREIGN KEY ("branch_id", "client_id", "schedule_id", "employee_id", "bundle_id")
            REFERENCES "public"."service_record_link_bundle" ("branch_id", "client_id", "schedule_id", "employee_id", "id")
            ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.service_record_link_bundle_member'::regclass
                   AND conname = 'fk_record_bundle_member_case') THEN
        ALTER TABLE "public"."service_record_link_bundle_member" ADD CONSTRAINT "fk_record_bundle_member_case"
            FOREIGN KEY ("branch_id", "client_id", "baby_id", "case_id") REFERENCES "public"."service_record_case" ("branch_id", "client_id", "baby_id", "id")
            ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.service_record_link_bundle_member'::regclass
                   AND conname = 'fk_record_bundle_member_assignment') THEN
        ALTER TABLE "public"."service_record_link_bundle_member" ADD CONSTRAINT "fk_record_bundle_member_assignment"
            FOREIGN KEY ("branch_id", "client_id", "schedule_id", "baby_id", "employee_id", "assignment_version")
            REFERENCES "public"."service_record_baby_assignment" ("branch_id", "client_id", "schedule_id", "baby_id", "employee_id", "version")
            ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.service_record_link_bundle'::regclass
                   AND conname = 'ck_record_bundle_link_token') THEN
        -- An unpadded encoding of 26 bytes leaves four data bits in the last character.
        ALTER TABLE "public"."service_record_link_bundle" ADD CONSTRAINT "ck_record_bundle_link_token"
            CHECK ("link_token" COLLATE "C" ~ '^efl_bundle__[A-Za-z0-9_-]{34}[AEIMQUYcgkosw048]$');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.service_record_link_bundle'::regclass
                   AND conname = 'ck_record_bundle_access_hash') THEN
        ALTER TABLE "public"."service_record_link_bundle" ADD CONSTRAINT "ck_record_bundle_access_hash"
            CHECK ("access_token_hash" COLLATE "C" ~ '^[0-9a-f]{64}$');
    END IF;
END $$;

-- Only the backend may read recoverable links or write verification state.
ALTER TABLE "public"."service_record_link_bundle" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."service_record_link_bundle_member" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."service_record_link_bundle", "public"."service_record_link_bundle_member" FROM PUBLIC;

DO $$
DECLARE api_role text;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format(
                'REVOKE ALL ON TABLE public.service_record_link_bundle, public.service_record_link_bundle_member FROM %I',
                api_role
            );
        END IF;
    END LOOP;
END $$;

COMMIT;
