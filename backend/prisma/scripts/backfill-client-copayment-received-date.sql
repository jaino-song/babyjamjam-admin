-- Operator only. Fill missing client copayment dates from the usable fields of
-- the pointed-at contract. Report client candidates, writes, and updated IDs.
--
-- Unlike the app, a newer row with NULL document_kind blocks the backfill
-- even if it uses a service-record template. A pointed-at row marked contract
-- can qualify despite its service-record template only if it carries all three
-- valid copayment fields unique to the contract form.
--
-- From this file's directory, dry-run first to see counts and IDs without saving:
-- psql -X -v ON_ERROR_STOP=1 -c 'BEGIN' -f backfill-client-copayment-received-date.sql -c 'ROLLBACK'
-- Then run to commit:
-- psql -X -v ON_ERROR_STOP=1 --single-transaction -f backfill-client-copayment-received-date.sql
--
-- Record the printed IDs, the date written for each ID, and when the committing run finished.
--
-- Lock the client row FOR UPDATE. Check and clear it in that same READ COMMITTED transaction.
-- Set copayment_received_date to NULL only if the run printed that client ID, the current
-- value still equals the date it wrote, and neither app writer wrote it after the run finished.
-- An equal date is not proof. Both writers can save the same date again.
-- Never roll back by ID alone:
-- contract creation and receipt issuance also write this column.
--
-- Check the writer records for that client, regardless of job status.
-- For standalone receipts, use message_trigger_job.created_at with standalone_request_id set.
-- For contract creation, use eformsign_document_job.created_at on contract creation jobs
-- and eformsign_dispatch_intent.created_at on legacy contract creation intents.
-- These are not commit times. Account for writes in flight at the backfill commit and for
-- any gap before the recorded finish time. Missing records or unclear timing cannot rule out a
-- later write. If you cannot show neither writer saved it, leave the row as is.
-- A kept date matches the client's own contract, while a cleared date loses what staff confirmed.
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, public, pg_temp;

WITH candidate_clients AS MATERIALIZED (
    SELECT id, branch_id, e_doc_id
    FROM client
    WHERE deleted_at IS NULL
      AND copayment_received_date IS NULL
      AND branch_id IS NOT NULL
      AND e_doc_id IS NOT NULL
), pointed_contracts AS (
    SELECT c.id, c.branch_id, c.e_doc_id, d.detail_payload
    FROM candidate_clients c
    JOIN eformsign_doc d ON d.document_id = c.e_doc_id
        AND d.document_kind = 'contract'
        AND d.branch_id = c.branch_id
        AND d.client_id = c.id
        AND d.service_record_case_id IS NULL
        AND d.voided_at IS NULL
        AND d.permanent_purge_requested_at IS NULL
    WHERE NOT EXISTS (
        SELECT 1
        FROM eformsign_doc newer
        WHERE newer.client_id = c.id
          AND newer.service_record_case_id IS NULL
          AND (newer.document_kind = 'contract' OR newer.document_kind IS NULL)
          AND (newer.created_date, newer.id) > (d.created_date, d.id)
    )
), field_text AS (
    SELECT d.id, d.branch_id, d.e_doc_id,
        receipt.parts ->> '본인부담금 수령 년도' AS year_text,
        receipt.parts ->> '본인부담금 수령 월' AS month_text,
        receipt.parts ->> '본인부담금 수령 일' AS day_text
    FROM pointed_contracts d
    CROSS JOIN LATERAL (
        SELECT jsonb_object_agg(
            f.field ->> 'id',
            regexp_replace(f.field ->> 'value', '^[[:space:]]+|[[:space:]]+$', '', 'g')
        ) AS parts
        FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(d.detail_payload -> 'fields') = 'array'
                THEN d.detail_payload -> 'fields' ELSE '[]'::jsonb END
        ) AS f(field)
        WHERE f.field ->> 'id' IN ('본인부담금 수령 년도', '본인부담금 수령 월', '본인부담금 수령 일')
        HAVING count(*) = 3 AND count(DISTINCT f.field ->> 'id') = 3
    ) receipt
), date_parts AS (
    SELECT id, branch_id, e_doc_id,
        CASE
            WHEN year_text COLLATE "C" ~ '^[0-9]{2}$' THEN 2000 + year_text::integer
            WHEN year_text COLLATE "C" ~ '^[0-9]{4}$' THEN year_text::integer
        END AS yyyy,
        CASE WHEN month_text COLLATE "C" ~ '^[0-9]{1,2}$' THEN month_text::integer END AS mm,
        CASE WHEN day_text COLLATE "C" ~ '^[0-9]{1,2}$' THEN day_text::integer END AS dd
    FROM field_text
), dates AS (
    SELECT id, branch_id, e_doc_id,
        CASE WHEN yyyy BETWEEN 2020 AND 2099
            AND mm BETWEEN 1 AND 12
            AND dd BETWEEN 1 AND CASE
                WHEN mm = 2 THEN 28 + (yyyy % 4 = 0 AND (yyyy % 100 <> 0 OR yyyy % 400 = 0))::integer
                WHEN mm IN (4, 6, 9, 11) THEN 30
                ELSE 31
            END
            THEN make_date(yyyy, mm, dd)
        END AS received_date
    FROM date_parts
), updated AS (
    UPDATE client c
    SET copayment_received_date = d.received_date
    FROM dates d
    WHERE c.id = d.id
      AND c.branch_id = d.branch_id
      AND c.e_doc_id = d.e_doc_id
      AND c.deleted_at IS NULL
      AND c.copayment_received_date IS NULL
      AND d.received_date IS NOT NULL
    RETURNING c.id
)
SELECT (SELECT count(*) FROM candidate_clients) AS candidate_count,
    count(*) AS updated_count,
    coalesce(array_agg(id ORDER BY id), '{}'::integer[]) AS updated_client_ids
FROM updated;
