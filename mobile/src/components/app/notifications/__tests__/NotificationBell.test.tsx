import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { NotificationBell } from '../NotificationBell';
import type { Notification } from '@/hooks/usePushNotification';

const mockPush = jest.fn();

jest.mock('@/hooks/use-back-closes-layer', () => ({
  useBackClosesLayer: jest.fn(),
  runAfterLayerRelease: (callback: () => void) => callback(),
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const mockFilteredClientsDialog = jest.fn<null, [{ open: boolean; clientId?: number }]>(() => null);

jest.mock('../FilteredClientsDialog', () => ({
  FilteredClientsDialog: (props: { open: boolean; clientId?: number }) => mockFilteredClientsDialog(props),
}));

const mockMarkAsReadMutate = jest.fn();
const mockMarkAllAsReadMutate = jest.fn();
let mockNotifications: Notification[] | undefined = [];
let mockNotificationsIsError = false;
let mockNotificationsError: unknown = null;
const mockNotificationsRefetch = jest.fn();
let mockUnreadCount: number | undefined = 3;
let mockUnreadCountIsError = false;
let mockUnreadCountError: unknown = null;
const mockUnreadCountRefetch = jest.fn();
let mockPwaNotificationsEnabled = false;
let mockIsSubscribed = true;

jest.mock('@/lib/notification-config', () => ({
  get PWA_NOTIFICATIONS_ENABLED() {
    return mockPwaNotificationsEnabled;
  },
}));

const mockUnreadNotificationWithUrl: Notification = {
  id: 1,
  title: '새 메시지가 도착했습니다',
  body: '홍길동님이 메시지를 보냈습니다',
  data: { url: '/clients/123' },
  sentAt: new Date().toISOString(),
  readAt: null,
  isRead: false,
};

const mockReadNotificationWithUrl: Notification = {
  id: 2,
  title: '읽은 알림',
  body: '이미 확인한 알림입니다',
  data: { url: '/employees/456' },
  sentAt: new Date().toISOString(),
  readAt: new Date().toISOString(),
  isRead: true,
};

const mockNotificationWithoutUrl: Notification = {
  id: 3,
  title: 'URL 없는 알림',
  body: '이동할 페이지가 없습니다',
  data: null,
  sentAt: new Date().toISOString(),
  readAt: null,
  isRead: false,
};

const mockNotificationWithDataButNoUrl: Notification = {
  id: 4,
  title: 'Data without URL',
  body: 'Has data object but no url property',
  data: { otherProp: 'value' },
  sentAt: new Date().toISOString(),
  readAt: null,
  isRead: false,
};

const mockLongBodyNotificationWithoutUrl: Notification = {
  id: 7,
  title: '긴 메시지 알림',
  body: '이것은 매우 긴 메시지입니다. '.repeat(20).trim(),
  data: null,
  sentAt: new Date().toISOString(),
  readAt: null,
  isRead: false,
};

const mockFilteredNotification: Notification = {
  id: 5,
  title: '서비스 시작 예정',
  body: '일주일 내로 시작되는 서비스 3건을 확인해 보세요',
  data: { url: '/clients/filtered?filter=starting-soon' },
  sentAt: new Date().toISOString(),
  readAt: null,
  isRead: false,
};

const mockIndividualClientNotification: Notification = {
  id: 6,
  title: '계약서 미발송',
  body: '홍길동 님에게 계약서가 발송되지 않았습니다',
  data: { url: '/clients?id=123' },
  sentAt: new Date().toISOString(),
  readAt: null,
  isRead: false,
};

jest.mock('@/hooks/usePushNotification', () => ({
  useMarkAsRead: () => ({ mutate: mockMarkAsReadMutate }),
  useMarkAllAsRead: () => ({ mutate: mockMarkAllAsReadMutate, isPending: false }),
  useUnreadCount: () => ({
    data: mockUnreadCount,
    isError: mockUnreadCountIsError,
    error: mockUnreadCountError,
    refetch: mockUnreadCountRefetch,
    isFetching: false,
  }),
  useNotifications: () => ({
    data: mockNotifications,
    isLoading: false,
    isError: mockNotificationsIsError,
    error: mockNotificationsError,
    refetch: mockNotificationsRefetch,
    isFetching: false,
  }),
  usePushNotification: () => ({
    isSupported: true,
    isSubscribed: mockIsSubscribed,
    permission: 'granted',
    isLoading: false,
    error: null,
    subscribe: jest.fn(),
  }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockNotifications = [mockUnreadNotificationWithUrl];
  mockNotificationsIsError = false;
  mockNotificationsError = null;
  mockUnreadCount = 3;
  mockUnreadCountIsError = false;
  mockUnreadCountError = null;
  mockPwaNotificationsEnabled = false;
  mockIsSubscribed = true;
});

describe('NotificationBell', () => {
  it('labels the normal notification bell trigger', () => {
    render(<NotificationBell />);

    expect(screen.getByRole('button', { name: '알림 열기' })).toBeInTheDocument();
  });

  it('labels the BellOff trigger when PWA notifications are not subscribed', () => {
    mockPwaNotificationsEnabled = true;
    mockIsSubscribed = false;

    render(<NotificationBell />);

    const trigger = screen.getByRole('button', { name: '알림 열기' });
    expect(trigger).toBeInTheDocument();
    expect(trigger.querySelector('svg')).toHaveClass('text-muted-foreground');
  });

  it('should call markAsRead.mutate when clicking unread notification', async () => {
    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    fireEvent.click(screen.getByTestId('notification-item-unread'));

    expect(mockMarkAsReadMutate).toHaveBeenCalledWith(1, expect.objectContaining({ onError: expect.any(Function) }));
    expect(mockMarkAsReadMutate).toHaveBeenCalledTimes(1);
  });

  it('marks unread rows with a dot instead of the old accent background, and keeps both titles bold', async () => {
    mockNotifications = [mockUnreadNotificationWithUrl, mockReadNotificationWithUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const unread = screen.getByTestId('notification-item-unread');
    // Regression guard: the old blue-row design must not reappear.
    expect(unread).not.toHaveClass('bg-accent');
    expect(unread).not.toHaveClass('text-accent-foreground');
    expect(unread.querySelector('[data-slot="unread-dot"]')).not.toBeNull();
    expect(screen.getByText(mockUnreadNotificationWithUrl.title).closest('p')).toHaveClass('font-bold');

    const read = screen.getByTestId('notification-item');
    expect(read).not.toHaveClass('bg-accent');
    expect(read.querySelector('[data-slot="unread-dot"]')).toBeNull();
    expect(screen.getByText(mockReadNotificationWithUrl.title).closest('p')).toHaveClass('font-bold');
  });

  it('gives unread rows a visually hidden "읽지 않음" label, since the dot itself is aria-hidden', async () => {
    mockNotifications = [mockUnreadNotificationWithUrl, mockReadNotificationWithUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const unread = screen.getByTestId('notification-item-unread');
    expect(unread.querySelector('.sr-only')).toHaveTextContent('읽지 않음');

    const read = screen.getByTestId('notification-item');
    expect(read.querySelector('.sr-only')).toBeNull();
  });

  it('removes the unread dot immediately on tap, even though the notification list still reports isRead=false', async () => {
    mockNotifications = [mockNotificationWithoutUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const item = screen.getByTestId('notification-item-unread');
    expect(item.querySelector('[data-slot="unread-dot"]')).not.toBeNull();

    fireEvent.click(item);

    expect(mockMarkAsReadMutate).toHaveBeenCalledWith(3, expect.objectContaining({ onError: expect.any(Function) }));
    // mockNotificationWithoutUrl.isRead never flips (markAsRead is mocked),
    // so this proves openedNotificationIds — not server isRead — drives the dot.
    expect(item.querySelector('[data-slot="unread-dot"]')).toBeNull();
    // data-testid stays keyed off server isRead, unaffected by local "opened" state.
    expect(item).toHaveAttribute('data-testid', 'notification-item-unread');
  });

  it('renders "모두 읽음" as a link-styled button and still marks all as read', async () => {
    mockNotifications = [mockUnreadNotificationWithUrl];
    mockUnreadCount = 3;

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const markAllButton = screen.getByRole('button', { name: '모두 읽음' });
    expect(markAllButton).toHaveAttribute('data-variant', 'link');

    fireEvent.click(markAllButton);

    expect(mockMarkAllAsReadMutate).toHaveBeenCalledTimes(1);
  });

  it('should NOT call markAsRead.mutate when clicking already-read notification', async () => {
    mockNotifications = [mockReadNotificationWithUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    fireEvent.click(screen.getByTestId('notification-item'));

    expect(mockMarkAsReadMutate).not.toHaveBeenCalled();
  });

  it('should call router.push with notification URL', async () => {
    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    fireEvent.click(screen.getByTestId('notification-item-unread'));

    expect(mockPush).toHaveBeenCalledWith('/clients/123');
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('should NOT call router.push when notification has no URL', async () => {
    mockNotifications = [mockNotificationWithoutUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    fireEvent.click(screen.getByTestId('notification-item-unread'));

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should close popover before navigation (verify via DOM)', async () => {
    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    fireEvent.click(screen.getByTestId('notification-item-unread'));

    await waitFor(() => {
      expect(screen.queryByTestId('notification-popover')).not.toBeInTheDocument();
    });

    expect(mockPush).toHaveBeenCalled();
  });

  it('should NOT call window.location.href (regression prevention)', async () => {
    const originalLocation = window.location;
    const hrefSetter = jest.fn();

    Object.defineProperty(window, 'location', {
      value: { ...originalLocation, href: '' },
      writable: true,
      configurable: true,
    });

    Object.defineProperty(window.location, 'href', {
      set: hrefSetter,
      configurable: true,
    });

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    fireEvent.click(screen.getByTestId('notification-item-unread'));

    expect(hrefSetter).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalled();

    Object.defineProperty(window, 'location', {
      value: originalLocation,
      writable: true,
      configurable: true,
    });
  });

  it('should handle notification.data without url property', async () => {
    mockNotifications = [mockNotificationWithDataButNoUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    fireEvent.click(screen.getByTestId('notification-item-unread'));

    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('should NOT call router.push when clicking filtered notification URL', async () => {
    mockNotifications = [mockFilteredNotification];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    fireEvent.click(screen.getByTestId('notification-item-unread'));

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('navigates to the clients page, without opening the dialog, for a contract-link confirmation notification', async () => {
    mockNotifications = [{
      id: 7,
      title: '계약서 연결 확인 필요',
      body: '전화번호가 같은 고객이 있지만 이름 또는 생년월일이 달라 계약서를 자동으로 연결하지 않았습니다.',
      data: { type: 'eformsign_link_confirmation_required', documentId: 'doc-1', clientId: 42, url: '/clients?id=42' },
      sentAt: new Date().toISOString(),
      readAt: null,
      isRead: false,
    }];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    fireEvent.click(screen.getByTestId('notification-item-unread'));

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/clients?id=42');
    expect(mockFilteredClientsDialog).not.toHaveBeenCalledWith(expect.objectContaining({ open: true }));
    expect(mockMarkAsReadMutate).toHaveBeenCalledWith(7, expect.objectContaining({ onError: expect.any(Function) }));
  });

  it('still opens the client dialog, not the page, for another notification type pointing at /clients?id=', async () => {
    mockNotifications = [{
      id: 8,
      title: '제공인력 지정 필요',
      body: '제공인력 지정이 필요합니다.',
      data: { type: 'eformsign_assignment_required', documentId: 'doc-2', clientId: 42, url: '/clients?id=42' },
      sentAt: new Date().toISOString(),
      readAt: null,
      isRead: false,
    }];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    fireEvent.click(screen.getByTestId('notification-item-unread'));

    expect(mockFilteredClientsDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ open: true, clientId: 42 }),
    );
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should NOT call router.push when clicking individual client notification URL', async () => {
    mockNotifications = [mockIndividualClientNotification];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    fireEvent.click(screen.getByTestId('notification-item-unread'));

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows an initial notification read failure with an explicit retry', async () => {
    mockNotifications = undefined;
    mockNotificationsIsError = true;
    mockNotificationsError = new Error('server detail must not be shown');

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByText('알림을 불러오지 못했어요')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(mockNotificationsRefetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('server detail must not be shown')).not.toBeInTheDocument();
  });

  it('keeps stale notifications visible while showing a refresh warning', async () => {
    mockNotificationsIsError = true;
    mockNotificationsError = new Error('server detail must not be shown');

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-item-unread')).toBeInTheDocument();
      expect(screen.getByText('알림 목록을 새로 불러오지 못했어요')).toBeInTheDocument();
    });
  });

  it('does not show an unread badge when the count read fails', async () => {
    mockUnreadCount = undefined;
    mockUnreadCountIsError = true;
    mockUnreadCountError = new Error('server detail must not be shown');

    render(<NotificationBell />);

    expect(screen.queryByTestId('notification-badge')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByText('읽지 않은 알림 수를 새로 불러오지 못했어요')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(mockUnreadCountRefetch).toHaveBeenCalledTimes(1);
  });

  it('expands a urlless notification in place on tap, without closing the popover', async () => {
    mockNotifications = [mockLongBodyNotificationWithoutUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const item = screen.getByTestId('notification-item-unread');
    expect(item).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(item);

    expect(mockMarkAsReadMutate).toHaveBeenCalledWith(7, expect.objectContaining({ onError: expect.any(Function) }));
    expect(mockMarkAsReadMutate).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByTestId('notification-popover')).toBeVisible();

    const bodyText = screen.getByText(mockLongBodyNotificationWithoutUrl.body);
    expect(bodyText).not.toHaveClass('truncate');
    expect(bodyText).toHaveClass('whitespace-pre-wrap', 'break-words');
    expect(item).toHaveAttribute('aria-expanded', 'true');

    // Tapping again collapses it back to truncated. (The mock notification
    // list never flips isRead, so markAsRead keeps firing on each tap here —
    // that matches existing, unchanged behaviour for already-viewed items.)
    fireEvent.click(item);

    expect(mockMarkAsReadMutate).toHaveBeenCalledTimes(2);
    expect(item).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(mockLongBodyNotificationWithoutUrl.body)).toHaveClass('truncate');
  });

  it('toggles the expanded state with a keyboard Enter press', async () => {
    mockNotifications = [mockLongBodyNotificationWithoutUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const item = screen.getByTestId('notification-item-unread');
    expect(item).toHaveAttribute('role', 'button');
    expect(item).toHaveAttribute('tabIndex', '0');

    fireEvent.keyDown(item, { key: 'Enter' });

    expect(item).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(mockLongBodyNotificationWithoutUrl.body)).toHaveClass('whitespace-pre-wrap');
  });

  it('toggles the expanded state with a keyboard Space press', async () => {
    mockNotifications = [mockLongBodyNotificationWithoutUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const item = screen.getByTestId('notification-item-unread');
    expect(item).toHaveAttribute('role', 'button');
    expect(item).toHaveAttribute('tabIndex', '0');

    fireEvent.keyDown(item, { key: ' ' });

    expect(item).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(mockLongBodyNotificationWithoutUrl.body)).toHaveClass('whitespace-pre-wrap');

    fireEvent.keyDown(item, { key: ' ' });

    expect(item).toHaveAttribute('aria-expanded', 'false');
  });

  it('links an expandable row to its body text via aria-controls', async () => {
    mockNotifications = [mockLongBodyNotificationWithoutUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const item = screen.getByTestId('notification-item-unread');
    const controlsId = item.getAttribute('aria-controls');
    expect(controlsId).toBeTruthy();

    const body = document.getElementById(controlsId as string);
    expect(body).not.toBeNull();
    expect(body).toHaveTextContent(mockLongBodyNotificationWithoutUrl.body);
  });

  it('does not set aria-controls on a non-expandable (url) notification row', async () => {
    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const item = screen.getByTestId('notification-item-unread');
    expect(item).not.toHaveAttribute('aria-controls');
  });

  it('collapses the expanded notification when the popover closes and reopens', async () => {
    mockNotifications = [mockLongBodyNotificationWithoutUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const item = screen.getByTestId('notification-item-unread');
    fireEvent.click(item);
    expect(item).toHaveAttribute('aria-expanded', 'true');

    // Close the popover.
    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.queryByTestId('notification-popover')).not.toBeInTheDocument();
    });

    // Reopen it.
    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const reopenedItem = screen.getByTestId('notification-item-unread');
    expect(reopenedItem).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(mockLongBodyNotificationWithoutUrl.body)).toHaveClass('truncate');
  });

  it('does not truncate the title of an expanded notification, and truncates it collapsed', async () => {
    mockNotifications = [mockLongBodyNotificationWithoutUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const item = screen.getByTestId('notification-item-unread');
    const title = screen.getByText(mockLongBodyNotificationWithoutUrl.title);

    // Collapsed: truncated.
    expect(title).toHaveClass('truncate');
    expect(title).not.toHaveClass('break-words');

    fireEvent.click(item);

    // Expanded: wraps instead of truncating.
    expect(title).not.toHaveClass('truncate');
    expect(title).toHaveClass('break-words');

    // Negative control: reverting to an unconditional `truncate` class
    // would make this assertion fail.
  });

  it('restores the unread dot when markAsRead fails', async () => {
    mockNotifications = [mockNotificationWithoutUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const item = screen.getByTestId('notification-item-unread');
    expect(item.querySelector('[data-slot="unread-dot"]')).not.toBeNull();

    fireEvent.click(item);

    // Optimistically removed on tap.
    expect(item.querySelector('[data-slot="unread-dot"]')).toBeNull();

    expect(mockMarkAsReadMutate).toHaveBeenCalledTimes(1);
    const [, opts] = mockMarkAsReadMutate.mock.calls[0];
    expect(typeof opts?.onError).toBe('function');

    // Simulate the mutation failing.
    act(() => {
      opts.onError();
    });

    // Negative control: without wiring onError to undo openedNotificationIds,
    // the dot would stay gone and this assertion would fail.
    expect(item.querySelector('[data-slot="unread-dot"]')).not.toBeNull();
  });

  it('gives the unread body pl-4 and loses it after a tap', async () => {
    mockNotifications = [mockNotificationWithoutUrl];

    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const item = screen.getByTestId('notification-item-unread');
    const body = screen.getByText(mockNotificationWithoutUrl.body);
    expect(body).toHaveClass('pl-4');

    fireEvent.click(item);

    expect(body).not.toHaveClass('pl-4');
  });

  it('still closes the popover and navigates for a notification with a url (unaffected by expand behaviour)', async () => {
    render(<NotificationBell />);

    fireEvent.click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-popover')).toBeVisible();
    });

    const item = screen.getByTestId('notification-item-unread');
    expect(item).not.toHaveAttribute('aria-expanded');

    fireEvent.click(item);

    await waitFor(() => {
      expect(screen.queryByTestId('notification-popover')).not.toBeInTheDocument();
    });

    expect(mockPush).toHaveBeenCalledWith('/clients/123');
  });
});
