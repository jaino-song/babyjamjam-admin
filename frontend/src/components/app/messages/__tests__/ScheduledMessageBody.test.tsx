import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { UpcomingMessageTriggerJob } from "@/features/message-triggers/types";
import { InfoCard } from "@/components/app/v3/InfoCard";
import { ScheduledMessageBody } from "../ScheduledMessageBody";
import { useScheduledJobMessageBody } from "../useScheduledJobMessageBody";

const mockGetBranchByKey = jest.fn();

jest.mock("@/features/system-templates/branch-context", () => ({
  useActiveBranchId: () => "branch-1",
  isBranchContextAligned: () => true,
}));
jest.mock("@/services/system-template.service", () => ({
  systemTemplateService: {
    getBranchByKey: (key: string, branchId: string) => mockGetBranchByKey(key, branchId),
    getByKey: jest.fn(),
  },
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeJob(
  templateKey: string,
  extra: { messageBody?: string; recipientName?: string } = {},
): UpcomingMessageTriggerJob {
  return {
    id: `job-${templateKey}`,
    templateKey,
    payload: {
      recipientName: extra.recipientName ?? "김하늘",
      recipientPhone: "010-0000-0000",
      templateVariables: {},
      ...(extra.messageBody === undefined ? {} : { messageBody: extra.messageBody }),
    },
  } as unknown as UpcomingMessageTriggerJob;
}

function systemTemplate(templateKey: string, content: string) {
  return { data: { templateKey, content, requiredVariables: [], customVariables: [] } };
}

const PARENT = "desktop_messages_sections_upcoming-detail-message_body_generated-msg-detail-content-body";

function Harness({ job }: { job: UpcomingMessageTriggerJob | null }) {
  return <ScheduledMessageBody state={useScheduledJobMessageBody(job)} dataComponent={PARENT} />;
}

function renderBody(job: UpcomingMessageTriggerJob | null) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<Harness job={job} />, {
    wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  });
  return {
    ...view,
    rerenderJob: (next: UpcomingMessageTriggerJob | null) => view.rerender(<Harness job={next} />),
  };
}

const FAILED_OLD_COPY = "예약 발송 메시지 본문을 불러올 수 없어요.";

beforeEach(() => {
  mockGetBranchByKey.mockReset();
});

describe("scheduled message body (02)", () => {
  it("waits only for the body line: same frame and field before and after the template arrives", async () => {
    const pending = deferred<ReturnType<typeof systemTemplate>>();
    mockGetBranchByKey.mockReturnValue(pending.promise);
    const { container } = renderBody(makeJob("INFO"));

    const frame = container.querySelector('[data-slot="scheduled-message-body"]') as HTMLElement;
    const field = screen.getByRole("textbox", { name: "메시지 내용" });
    expect(frame).toHaveAttribute("data-state", "pending");
    expect(frame).toHaveAttribute("aria-busy", "true");
    expect(field).toHaveValue("");
    expect(screen.getByRole("status", { name: "예약 발송 메시지 본문을 불러오는 중" })).toBeInTheDocument();
    // No default/failure wording before the response, no actions.
    expect(screen.queryByText(FAILED_OLD_COPY)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    await act(async () => {
      pending.resolve(systemTemplate("INFO", "{{name}}님께 운영 안내를 드려요"));
    });

    await waitFor(() => expect(frame).toHaveAttribute("data-state", "ready"));
    expect(container.querySelector('[data-slot="scheduled-message-body"]')).toBe(frame);
    expect(screen.getByRole("textbox", { name: "메시지 내용" })).toBe(field);
    expect(frame).not.toHaveAttribute("aria-busy");
    expect(field).toHaveValue("김하늘님께 운영 안내를 드려요");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(FAILED_OLD_COPY)).not.toBeInTheDocument();
  });

  it("keeps the full parent path in every data-component, with no restarted name", async () => {
    mockGetBranchByKey.mockReturnValue(new Promise(() => {}));
    const { container } = renderBody(makeJob("INFO"));
    const base = `${PARENT}_message-body`;

    expect(container.querySelector('[data-slot="scheduled-message-body"]')).toHaveAttribute("data-component", base);
    expect(screen.getByRole("textbox", { name: "메시지 내용" })).toHaveAttribute("data-component", `${base}_field`);
    expect(container.querySelector('[data-slot="scheduled-message-body-skeleton"]')).toHaveAttribute(
      "data-component",
      `${base}_skeleton`,
    );
    expect(container.querySelector('[data-component="desktop_messages_sections_msg-field"]')).toBeNull();
  });

  it("nests under the rendered InfoCard body, so each name extends its direct parent's name", () => {
    mockGetBranchByKey.mockReturnValue(new Promise(() => {}));
    const card = "desktop_messages_sections_upcoming-detail-message";
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <InfoCard title="메시지 내용" data-component={card}>
          <div data-component={PARENT}>
            <ScheduledMessageBody state={{ status: "pending" }} dataComponent={PARENT} />
          </div>
        </InfoCard>
      </QueryClientProvider>,
    );

    const parent = container.querySelector(`[data-component="${PARENT}"]`) as HTMLElement;
    const cardBody = parent.parentElement as HTMLElement;
    expect(cardBody).toHaveAttribute("data-component", `${card}_body`);
    expect(PARENT.startsWith(`${card}_body_`)).toBe(true);
    const frame = parent.querySelector('[data-slot="scheduled-message-body"]') as HTMLElement;
    expect(frame.getAttribute("data-component")?.startsWith(`${PARENT}_`)).toBe(true);
  });

  it("never shows another template's body while the next job's template is pending", async () => {
    const infoRequest = deferred<ReturnType<typeof systemTemplate>>();
    const thanksRequest = deferred<ReturnType<typeof systemTemplate>>();
    mockGetBranchByKey.mockImplementation((key: string) =>
      key === "INFO" ? infoRequest.promise : thanksRequest.promise,
    );
    const view = renderBody(makeJob("INFO"));

    await act(async () => {
      infoRequest.resolve(systemTemplate("INFO", "A 템플릿 본문"));
    });
    expect(await screen.findByDisplayValue("A 템플릿 본문")).toBeInTheDocument();

    view.rerenderJob(makeJob("THANKS"));

    expect(screen.getByRole("textbox", { name: "메시지 내용" })).toHaveValue("");
    expect(screen.queryByDisplayValue("A 템플릿 본문")).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "예약 발송 메시지 본문을 불러오는 중" })).toBeInTheDocument();

    await act(async () => {
      thanksRequest.resolve(systemTemplate("THANKS", "B 템플릿 본문"));
    });
    expect(await screen.findByDisplayValue("B 템플릿 본문")).toBeInTheDocument();
  });

  it("shows text already on the job immediately, without a skeleton", () => {
    mockGetBranchByKey.mockReturnValue(deferred().promise);
    const { container } = renderBody(makeJob("INFO", { messageBody: "  이미 만들어진 본문  " }));

    expect(screen.getByRole("textbox", { name: "메시지 내용" })).toHaveValue("이미 만들어진 본문");
    expect(container.querySelector('[data-slot="scheduled-message-body"]')).toHaveAttribute("data-state", "ready");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(FAILED_OLD_COPY)).not.toBeInTheDocument();
  });

  it("shows the service-info default text immediately while its template is still pending", () => {
    mockGetBranchByKey.mockReturnValue(deferred().promise);
    renderBody(makeJob("SERVICE_INFO", { recipientName: "이서연" }));

    const field = screen.getByRole("textbox", { name: "메시지 내용" }) as HTMLTextAreaElement;
    expect(field.value).toContain("이서연");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(FAILED_OLD_COPY)).not.toBeInTheDocument();
  });

  it("states an unsupported job type separately, with no skeleton, retry or request", () => {
    const { container } = renderBody(makeJob("NOT_A_REGISTERED_TEMPLATE"));

    expect(container.querySelector('[data-slot="scheduled-message-body"]')).toHaveAttribute("data-state", "unsupported");
    expect(screen.getByText("이 유형의 예약 발송은 메시지 본문을 미리 볼 수 없어요.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "메시지 내용" })).toHaveValue("");
    expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
    expect(mockGetBranchByKey).not.toHaveBeenCalled();
  });

  it("ends in an explicit retryable failure, then recovers with exactly one more request", async () => {
    const first = deferred<ReturnType<typeof systemTemplate>>();
    const second = deferred<ReturnType<typeof systemTemplate>>();
    mockGetBranchByKey.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { container } = renderBody(makeJob("INFO"));
    const frame = container.querySelector('[data-slot="scheduled-message-body"]');

    await act(async () => {
      first.reject(new Error("server down"));
      await first.promise.catch(() => undefined);
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("예약 발송 메시지 본문을 불러오지 못했어요");
    expect(screen.queryByText("이 유형의 예약 발송은 메시지 본문을 미리 볼 수 없어요.")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "메시지 내용" })).toHaveValue("");
    expect(container.querySelector('[data-slot="scheduled-message-body"]')).toBe(frame);
    expect(mockGetBranchByKey).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(mockGetBranchByKey).toHaveBeenCalledTimes(2);

    await act(async () => {
      second.resolve(systemTemplate("INFO", "복구된 본문"));
    });
    expect(await screen.findByDisplayValue("복구된 본문")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
