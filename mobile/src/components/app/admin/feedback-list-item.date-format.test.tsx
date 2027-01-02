import { render, screen } from '@testing-library/react';

import { FeedbackListItemContent } from './feedback-list-item';

it.each([
  ['2026-12-31T15:04:05Z', '2027.01.01 00:04'],
  ['invalid', '-'],
])('formats the feedback timestamp %s in Korea time', (createdAt, expected) => {
  render(
    <FeedbackListItemContent
      data-component="mobile_admin_feedback_list"
      feedback={{
        id: 'feedback-1',
        type: 'positive',
        comment: '도움이 됐어요',
        createdAt,
        user: { id: 'user-1', name: '사용자', email: null },
        message: { id: 'message-1', content: '안내', role: 'assistant', timestamp: createdAt },
      }}
    />,
  );

  expect(screen.getByText(expected)).toBeInTheDocument();
});
