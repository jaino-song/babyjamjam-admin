BEGIN;

-- CreateTable
CREATE TABLE IF NOT EXISTS "eformsign_document_job_failure_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "branch_id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "ordinal" BIGINT NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eformsign_document_job_failure_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "eformsign_job_failure_positive_ordinal" CHECK ("ordinal" >= 1),
    CONSTRAINT "eformsign_job_failure_status" CHECK ("status" IN ('failed', 'requires_attention'))
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_eformsign_job_failure_branch_job_ordinal" ON "eformsign_document_job_failure_events"("branch_id", "job_id", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "eformsign_job_failure_branch_ordinal_key" ON "eformsign_document_job_failure_events"("branch_id", "ordinal");

-- Backend-only history; preserve owner access and add no policies or roles.
ALTER TABLE public."eformsign_document_job_failure_events" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."eformsign_document_job_failure_events" FROM PUBLIC;
DO $$
DECLARE api_role text;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL ON TABLE public.eformsign_document_job_failure_events FROM %I', api_role);
        END IF;
    END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.prevent_eformsign_job_failure_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    RAISE EXCEPTION 'eformsign_document_job_failure_events is append-only';
END;
$$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger WHERE tgname = 'eformsign_job_failure_no_row_mutation'
          AND tgrelid = 'public.eformsign_document_job_failure_events'::regclass
    ) THEN
        CREATE TRIGGER eformsign_job_failure_no_row_mutation
            BEFORE UPDATE OR DELETE ON public."eformsign_document_job_failure_events"
            FOR EACH ROW EXECUTE FUNCTION public.prevent_eformsign_job_failure_event_mutation();
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger WHERE tgname = 'eformsign_job_failure_no_truncate'
          AND tgrelid = 'public.eformsign_document_job_failure_events'::regclass
    ) THEN
        CREATE TRIGGER eformsign_job_failure_no_truncate
            BEFORE TRUNCATE ON public."eformsign_document_job_failure_events"
            FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_eformsign_job_failure_event_mutation();
    END IF;
END $$;

COMMIT;
