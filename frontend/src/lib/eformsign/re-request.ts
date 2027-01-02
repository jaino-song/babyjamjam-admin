import { getStatusCategory } from "@/lib/eformsign/status-codes";

interface ReRequestStatus {
  status_type?: string;
  step_type?: string;
  step_index?: string;
}

/** The document still waits on a participant (05) step, which is the only step eformsign re-requests. */
export function canReRequestStatus(status: ReRequestStatus | null | undefined): boolean {
  return (
    getStatusCategory(status?.status_type) === "in-progress" &&
    status?.step_type === "05" &&
    Boolean(status?.step_index)
  );
}
