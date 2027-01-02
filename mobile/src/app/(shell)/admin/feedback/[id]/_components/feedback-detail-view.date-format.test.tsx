import { render, screen, within } from '@testing-library/react';

import { FeedbackDetailView } from './feedback-detail-view';

it('shows the feedback and conversation timestamps in Korea time', () => {
  const message = {
    id: 'message-1',
    content: '문의 내용',
    role: 'user',
    timestamp: '2026-12-31T15:04:05Z',
  };
  render(
    <FeedbackDetailView
      state="ready"
      isFetching={false}
      onBack={jest.fn()}
      onRetry={jest.fn()}
      feedback={{
        id: 'feedback-1',
        type: 'positive',
        comment: null,
        createdAt: '2027-01-01T06:05:00Z',
        user: { id: 'user-1', name: '사용자', email: null },
        message,
        session: { id: 'session-1', messages: [message] },
      }}
    />,
  );

  expect(screen.getByText('2027.01.01 15:05')).toBeInTheDocument();
  const conversation = screen.getByRole('region', { name: '대화 메시지' });
  expect(within(conversation).getByText('2027.01.01 00:04')).toBeInTheDocument();
});
