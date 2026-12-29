import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { getFeedbackDetail } from '@/lib/api/admin';
import type { FeedbackDetail } from '@/lib/api/admin';
import FeedbackDetailPage from './page';

const CHAT_HEIGHT = 'h-[min(60dvh,28rem)]';
const mockPush = jest.fn();
let mockFeedbackId = 'fb-a';
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  useParams: () => ({ id: mockFeedbackId }),
}));
jest.mock('remark-gfm', () => () => {});
jest.mock('@/lib/api/admin', () => ({ getFeedbackDetail: jest.fn() }));

const fetchDetail = jest.mocked(getFeedbackDetail);

const feedbackA: FeedbackDetail = {
  id: 'fb-a',
  type: 'positive',
  comment: 'A 코멘트: 아주 좋았어요',
  createdAt: '2026-10-01T03:00:00.000Z',
  user: { id: 'u-a', name: 'A 사용자', email: 'a@example.test' },
  message: { id: 'a2' },
  session: {
    id: 's-a',
    messages: [
      { id: 'a1', role: 'user', content: 'A 질문입니다', timestamp: '2026-10-01T03:00:00.000Z' },
      { id: 'a2', role: 'assistant', content: 'A 답변입니다', timestamp: '2026-10-01T03:01:00.000Z' },
    ],
  },
} as FeedbackDetail;

const feedbackB: FeedbackDetail = {
  id: 'fb-b',
  type: 'negative',
  comment: null,
  createdAt: '2026-10-02T05:00:00.000Z',
  user: { id: 'u-b', name: 'B 사용자', email: null },
  message: { id: 'b1' },
  session: {
    id: 's-b',
    messages: [{ id: 'b1', role: 'user', content: 'B 질문입니다', timestamp: '2026-10-02T05:00:00.000Z' }],
  },
} as FeedbackDetail;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(seed?: (client: QueryClient) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed?.(client);
  const tree = () => (
    <QueryClientProvider client={client}>
      <FeedbackDetailPage />
    </QueryClientProvider>
  );
  const view = render(tree());
  // A fresh element each time so React re-renders and re-reads the (mocked) route param.
  return { client, rerenderPage: () => view.rerender(tree()), ...view };
}

const root = (container: HTMLElement) => container.querySelector('[data-component="mobile_admin_feedback-detail"]') as HTMLElement;

beforeEach(() => {
  jest.resetAllMocks();
  mockFeedbackId = 'fb-a';
});

describe('mobile admin feedback detail', () => {
  it('shows the frame and labels first, waits only on values, and fills the same nodes when A resolves', async () => {
    const pending = deferred<FeedbackDetail>();
    fetchDetail.mockReturnValue(pending.promise);
    const { container } = setup();

    const frame = root(container);
    expect(frame).toHaveAttribute('data-state', 'pending');
    expect(frame).toHaveAttribute('aria-busy', 'true');
    const back = screen.getByRole('button', { name: '←' });
    const infoHeading = screen.getByRole('heading', { name: '피드백 정보' });
    const chatHeading = screen.getByRole('heading', { name: '대화 내역' });
    const labels = ['유형:', '사용자:', '날짜:'].map((label) => screen.getByText(label));
    const chatList = screen.getByRole('region', { name: '대화 메시지' });

    // Values wait; optional comment is not assumed; nothing is a made-up default.
    expect(screen.queryByText('코멘트:')).not.toBeInTheDocument();
    expect(screen.queryByText('익명')).not.toBeInTheDocument();
    expect(screen.queryByText('긍정적')).not.toBeInTheDocument();
    expect(screen.queryByText('부정적')).not.toBeInTheDocument();
    expect(screen.queryByText('피드백을 찾을 수 없습니다')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(frame.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThanOrEqual(5);
    expect(chatList.querySelectorAll('[data-slot="skeleton"]').length).toBe(2);
    expect(chatList).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('status')).toHaveTextContent('피드백을 불러오는 중');

    // The back control works while pending.
    fireEvent.click(back);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/admin/feedback');

    await act(async () => pending.resolve(feedbackA));

    expect(await screen.findByText('A 질문입니다')).toBeInTheDocument();
    expect(root(container)).toBe(frame);
    expect(frame).toHaveAttribute('data-state', 'ready');
    expect(frame).not.toHaveAttribute('aria-busy');
    expect(screen.getByRole('button', { name: '←' })).toBe(back);
    expect(screen.getByRole('heading', { name: '피드백 정보' })).toBe(infoHeading);
    expect(screen.getByRole('heading', { name: '대화 내역' })).toBe(chatHeading);
    expect(['유형:', '사용자:', '날짜:'].map((label) => screen.getByText(label))).toEqual(labels);
    expect(screen.getByRole('region', { name: '대화 메시지' })).toBe(chatList);
    expect(screen.getByText('긍정적')).toBeInTheDocument();
    expect(screen.getByText('👍')).toBeInTheDocument();
    expect(screen.getByText('A 사용자')).toBeInTheDocument();
    expect(screen.getByText('a@example.test')).toBeInTheDocument();
    expect(screen.getByText('코멘트:')).toBeInTheDocument();
    expect(screen.getByText('A 코멘트: 아주 좋았어요')).toBeInTheDocument();
    expect(within(chatList).getByText('A 질문입니다')).toBeInTheDocument();
    expect(within(chatList).getByText('A 답변입니다')).toBeInTheDocument();
    expect(within(chatList).getByText('⭐ 피드백 대상')).toBeInTheDocument();
    expect(frame.querySelectorAll('[data-slot="skeleton"]').length).toBe(0);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(fetchDetail).toHaveBeenCalledTimes(1);
  });

  it('never leaks A into B: a changed identity waits with its own skeletons, then shows B without a comment', async () => {
    fetchDetail.mockResolvedValueOnce(feedbackA);
    const { rerenderPage, container } = setup((client) => client.setQueryData(['feedbackDetail', 'fb-a'], feedbackA));
    // Cached A renders at once, with no waiting state.
    expect(screen.getByText('A 사용자')).toBeInTheDocument();
    expect(screen.getByText('A 코멘트: 아주 좋았어요')).toBeInTheDocument();

    const pendingB = deferred<FeedbackDetail>();
    fetchDetail.mockReturnValue(pendingB.promise);
    mockFeedbackId = 'fb-b';
    rerenderPage();

    expect(root(container)).toHaveAttribute('data-state', 'pending');
    for (const leaked of ['A 사용자', 'a@example.test', 'A 코멘트: 아주 좋았어요', 'A 질문입니다', 'A 답변입니다', '긍정적']) {
      expect(screen.queryByText(leaked)).not.toBeInTheDocument();
    }
    expect(screen.queryByText('코멘트:')).not.toBeInTheDocument();
    expect(screen.getByText('유형:')).toBeInTheDocument();
    expect(screen.getByText('피드백 정보')).toBeInTheDocument();
    expect(screen.getByText('대화 내역')).toBeInTheDocument();

    await act(async () => pendingB.resolve(feedbackB));

    expect(await screen.findByText('B 질문입니다')).toBeInTheDocument();
    expect(screen.getByText('B 사용자')).toBeInTheDocument();
    expect(screen.getByText('부정적')).toBeInTheDocument();
    expect(screen.getByText('👎')).toBeInTheDocument();
    expect(screen.queryByText('코멘트:')).not.toBeInTheDocument();
    for (const leaked of ['A 사용자', 'A 코멘트: 아주 좋았어요', 'A 질문입니다', 'A 답변입니다']) {
      expect(screen.queryByText(leaked)).not.toBeInTheDocument();
    }
  });

  it('ends a failed load in an explicit failure with the back button and a retry that refetches once', async () => {
    fetchDetail.mockRejectedValueOnce(new Error('offline'));
    const { container } = setup();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('피드백을 불러오지 못했습니다');
    expect(screen.getByRole('button', { name: '←' })).toBeInTheDocument();
    expect(screen.queryByText('피드백을 찾을 수 없습니다')).not.toBeInTheDocument();
    expect(screen.queryByText('코멘트:')).not.toBeInTheDocument();
    expect(root(container)).toHaveAttribute('data-state', 'load-failed');

    fetchDetail.mockResolvedValueOnce(feedbackA);
    fireEvent.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.getByText('A 질문입니다')).toBeInTheDocument());
    expect(fetchDetail).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the information and chat cards as the same bounded nodes from pending through a comment, no comment and every failure', async () => {
    const card = (container: HTMLElement, suffix: string) => container.querySelector(`[data-component$="${suffix}"]`) as HTMLElement;
    const pendingA = deferred<FeedbackDetail>();
    fetchDetail.mockReturnValue(pendingA.promise);
    const { container, rerenderPage } = setup();

    const info = card(container, '_content_info');
    const grid = card(container, '_content_info_grid');
    const chat = card(container, '_content_chat');
    const chatList = screen.getByRole('region', { name: '대화 메시지' });
    const infoRegion = screen.getByRole('region', { name: '피드백 정보 내용' });
    expect(infoRegion).toBe(grid);
    // The comment lives inside a bounded, scrollable area, so it can never grow the card.
    for (const bounded of [grid, chatList]) {
      expect(bounded.className.split(/\s+/)).toContain(bounded === grid ? 'h-48' : CHAT_HEIGHT);
      expect(bounded.className).toContain('overflow-y-auto');
      expect(bounded).toHaveAttribute('tabindex', '0');
    }
    expect(info.contains(grid)).toBe(true);
    const sameFrame = () => {
      expect(card(container, '_content_info')).toBe(info);
      expect(card(container, '_content_info_grid')).toBe(grid);
      expect(card(container, '_content_chat')).toBe(chat);
      expect(screen.getByRole('region', { name: '대화 메시지' })).toBe(chatList);
      expect(screen.getByText('피드백 정보')).toBeInTheDocument();
      expect(screen.getByText('대화 내역')).toBeInTheDocument();
      for (const label of ['유형:', '사용자:', '날짜:']) expect(screen.getByText(label)).toBeInTheDocument();
    };
    sameFrame();

    await act(async () => pendingA.resolve(feedbackA));
    expect(await screen.findByText('A 코멘트: 아주 좋았어요')).toBeInTheDocument();
    sameFrame();
    expect(grid.contains(screen.getByText('A 코멘트: 아주 좋았어요'))).toBe(true);

    // B has no comment: the same cards remain.
    fetchDetail.mockResolvedValue(feedbackB);
    mockFeedbackId = 'fb-b';
    rerenderPage();
    expect(await screen.findByText('B 질문입니다')).toBeInTheDocument();
    expect(screen.queryByText('코멘트:')).not.toBeInTheDocument();
    sameFrame();

    // A load failure keeps both cards, shows no stale values, and retries.
    fetchDetail.mockRejectedValue(new Error('offline'));
    mockFeedbackId = 'fb-c';
    rerenderPage();
    const alert = await screen.findByRole('alert');
    expect(chatList.contains(alert)).toBe(true);
    expect(alert.getAttribute('data-component')).toBe(`${chatList.getAttribute('data-component')}_load-error`);
    expect(root(container)).toHaveAttribute('data-state', 'load-failed');
    sameFrame();
    for (const stale of ['A 사용자', 'B 사용자', 'A 코멘트: 아주 좋았어요', 'B 질문입니다', '긍정적', '부정적', '익명']) {
      expect(screen.queryByText(stale)).not.toBeInTheDocument();
    }
    expect(grid.querySelectorAll('[data-slot="skeleton"]').length).toBe(0);
    fetchDetail.mockResolvedValue(feedbackA);
    fireEvent.click(within(alert).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('A 질문입니다')).toBeInTheDocument();
    sameFrame();

    // Not found keeps both cards too.
    const notFound = Object.assign(new Error('missing'), { response: { status: 404 } });
    fetchDetail.mockRejectedValue(notFound);
    mockFeedbackId = 'fb-d';
    rerenderPage();
    expect(await screen.findByText('피드백을 찾을 수 없습니다')).toBeInTheDocument();
    expect(root(container)).toHaveAttribute('data-state', 'not-found');
    expect(chatList.contains(screen.getByText('피드백을 찾을 수 없습니다'))).toBe(true);
    expect(screen.getByText('피드백을 찾을 수 없습니다').closest('[data-component]')?.getAttribute('data-component')).toBe(`${chatList.getAttribute('data-component')}_not-found`);
    sameFrame();
  });

  it('gives every message row its own full-path selector so sibling rows never share one', async () => {
    fetchDetail.mockResolvedValue(feedbackA);
    const { container } = setup();

    await screen.findByText('A 질문입니다');
    const chatList = screen.getByRole('region', { name: '대화 메시지' });
    const rows = Array.from(chatList.children) as HTMLElement[];
    expect(rows).toHaveLength(2);
    const selectors = rows.map((row) => row.getAttribute('data-component') as string);
    expect(new Set(selectors).size).toBe(2);
    selectors.forEach((selector, index) => {
      expect(selector).toMatch(/_chat_list_row-a[12]$/);
      expect(container.querySelectorAll(`[data-component="${selector}"]`)).toHaveLength(1);
      expect(selector).toBe(`${chatList.getAttribute('data-component')}_row-${['a1', 'a2'][index]}`);
    });
  });

  it('keeps label, user and date geometry classes identical between pending and a long-email record', async () => {
    const pending = deferred<FeedbackDetail>();
    fetchDetail.mockReturnValue(pending.promise);
    const { container } = setup();
    const grab = () => {
      const base = 'mobile_admin_feedback-detail_content_info_grid';
      return {
        labels: ['유형:', '사용자:', '날짜:'].map((label) => screen.getByText(label)),
        user: container.querySelector(`[data-component="${base}_user_value"]`) as HTMLElement,
        date: container.querySelector(`[data-component="${base}_date"]`) as HTMLElement,
      };
    };
    const before = grab();
    const dateClass = before.date.className;
    before.labels.forEach((label) => expect(label).toHaveClass('w-24', 'shrink-0'));
    expect(before.user).toHaveClass('h-11', 'min-w-0', 'flex-1', 'overflow-hidden');
    expect(before.user).not.toHaveClass('min-h-11');
    expect(before.date).toHaveClass('min-h-12');
    // Skeletons may never be wider than the value column.
    container.querySelectorAll('[data-component*="_grid_user_value_"], [data-component*="_grid_date_value_"]').forEach((node) => expect(node).toHaveClass('max-w-full'));

    const longEmail = `${'a'.repeat(60)}@example.test`;
    await act(async () => pending.resolve({ ...feedbackA, user: { ...feedbackA.user, email: longEmail } } as FeedbackDetail));
    expect(await screen.findByText(longEmail)).toHaveClass('break-all');

    const after = grab();
    expect(after.labels).toEqual(before.labels);
    after.labels.forEach((label) => expect(label).toHaveClass('w-24', 'shrink-0'));
    // The user value slot is the same bounded height in both phases, so a long email can never push the date row down;
    // overflow scrolls inside the slot, which is keyboard-focusable.
    expect(after.user).toHaveClass('h-11', 'min-w-0', 'flex-1', 'overflow-y-auto', 'overscroll-contain');
    expect(after.user).not.toHaveClass('min-h-11');
    expect(after.user).toHaveAttribute('tabindex', '0');
    expect(after.user).toHaveAttribute('role', 'region');
    expect(after.user).toHaveAccessibleName('사용자 정보');
    expect(after.user).toContainElement(screen.getByText(longEmail));
    expect(after.date.className).toBe(dateClass);
    expect(container.querySelector('[data-component$="_grid_date_value"]')).toHaveClass('min-w-0', 'flex-1');
  });
});
