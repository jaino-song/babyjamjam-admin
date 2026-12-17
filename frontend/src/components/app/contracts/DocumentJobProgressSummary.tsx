import { AlertTriangle, Check, Clock3 } from "lucide-react";
import { documentJobPipelineStep } from "@/features/document-jobs/progress-step";
import type { ContractDocumentJob } from "./ContractDocumentJobsPopover";

interface DocumentJobProgressSummaryProps {
  job: ContractDocumentJob;
  action?: React.ReactNode;
  retryAction?: React.ReactNode;
  secondaryAction?: React.ReactNode;
  "data-component"?: string;
}
type ProgressView = { title: string; state: "waiting" | "unknown" | "done" | "error"; value?: number };

const RUNNING_STEPS = {
  dispatch_authorized: { title: "전송 준비 중", value: 25 },
  "client-started": { title: "문서 작성 중", value: 50 },
  "info-inserted": { title: "문서 작성 중", value: 50 },
  creating: { title: "전송 중", value: 75 },
  sent: { title: "전송 결과 확인 중", value: 90 },
};

/** Geometry only: these synthetic counts never infer a document-job checkpoint. */
export function documentJobProgressPercent(done: number, total: number): number {
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(100, Math.max(0, done / total * 100));
}
function progressView(job: ContractDocumentJob): ProgressView {
  const step = job.progressStep;
  if (job.status === "completed" && step === "manual_resolved") return { state: "done", value: 100, title: "직접 처리됨" };
  if (step === "manual_in_progress" || step?.startsWith("manual_in_progress:")) return { state: "unknown", title: "수동 처리중" };
  if (job.status === "completed") return { state: "done", value: 100, title: "전송 완료" };
  if (job.status === "reconciling") return { state: "unknown", title: "현재 상태 확인 중" };
  if (job.status === "failed" || job.status === "requires_attention") return { state: "error", title: "처리 실패" };
  if (job.documentKind === "service_contract" && job.status === "queued") return { state: "waiting", value: 0, title: "처리 대기" };
  const checkpoint = documentJobPipelineStep(job);
  if (job.status === "processing" && checkpoint) return { state: "waiting", ...RUNNING_STEPS[checkpoint] };
  return { state: "unknown", title: "현재 상태 확인 중" };
}

export function DocumentJobProgressSummary({ job, action, retryAction, secondaryAction, "data-component": base }: DocumentJobProgressSummaryProps): React.ReactElement {
  const view = progressView(job);
  const sub = (suffix: string) => base ? `${base}_${suffix}` : undefined;
  const circumference = 2 * Math.PI * 40;
  const percent = view.value === undefined ? undefined : documentJobProgressPercent(view.value, 100);
  const Icon = view.state === "done" ? Check : view.state === "error" ? AlertTriangle : Clock3;
  const arcColor = view.state === "done" ? "text-status-success-fg" : view.state === "error" ? "text-status-danger-fg" : "text-v3-primary";
  const centerColor = view.state === "done" ? "bg-status-success-fg text-white" : view.state === "error" ? "bg-status-danger-fg text-white" : view.state === "waiting" ? "bg-white text-v3-primary" : "bg-white text-v3-text-muted";
  return <section data-component={base} data-slot="job-progress-section" data-source-component="DocumentJobProgressSummary" className="flex w-full flex-col items-center gap-5 py-2">
    <div data-component={sub("hero")} data-slot="progress-hero" className="flex flex-col items-center gap-2.5 text-center">
      <div data-component={sub("hero_ring")} data-slot="progress-ring" data-state={view.state} className="relative h-[calc(84px*var(--glint-ui-scale,1))] w-[calc(84px*var(--glint-ui-scale,1))] shrink-0"
        role={percent === undefined ? "status" : "progressbar"} aria-label={view.title}
        aria-valuenow={percent} aria-valuemin={percent === undefined ? undefined : 0} aria-valuemax={percent === undefined ? undefined : 100} aria-valuetext={percent === undefined ? undefined : view.title}>
        <svg data-component={sub("hero_ring_svg")} data-slot="progress-ring-svg" viewBox="0 0 84 84" width="84" height="84" aria-hidden="true" className="absolute inset-0 -rotate-90 overflow-visible fill-none">
          <circle data-component={sub("hero_ring_svg_track")} data-slot="progress-track" cx="42" cy="42" r="40" strokeWidth="5" className="stroke-current text-v3-border" />
          <circle data-component={sub("hero_ring_svg_arc")} data-slot="progress-arc" cx="42" cy="42" r="40" strokeWidth="5" strokeLinecap="round"
            strokeDasharray={circumference} strokeDashoffset={percent === undefined ? circumference : circumference * (1 - percent / 100)} strokeOpacity={percent === undefined ? 0 : 1} className={`stroke-current ${arcColor}`} />
        </svg>
        <div data-component={sub("hero_ring_center")} data-slot="progress-center" className={`absolute inset-[calc(12px*var(--glint-ui-scale,1))] grid place-items-center rounded-full shadow-v3 ${centerColor}`}>
          <Icon data-component={sub("hero_ring_center_icon")} aria-hidden="true" className="size-[calc(24px*var(--glint-ui-scale,1))]" strokeWidth={view.state === "done" || view.state === "error" ? 3 : 2} />
        </div>
      </div>
      <h3 data-component={sub("hero_title")} data-slot="progress-title" aria-live="polite" className={`text-[calc(17px*var(--glint-ui-text-scale,1))] font-bold leading-[1.375] ${view.state === "error" ? "text-status-danger-fg" : "text-v3-dark"}`}>{view.title}</h3>
    </div>
    {action != null ? <div data-component={sub("action")} data-slot="progress-action" className="w-full">{action}</div> : null}
    {retryAction != null ? <div data-component={sub("retry")} data-slot="progress-retry" className="w-full">{retryAction}</div> : null}
    {secondaryAction != null ? <div data-component={sub("cancel")} data-slot="progress-cancel" className="w-full">{secondaryAction}</div> : null}
  </section>;
}
