import { act, fireEvent, render, screen, within } from '@testing-library/react';

import { useState } from 'react';

import { VersionHistory } from './VersionHistory';

const mockRollback = jest.fn();

jest.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: undefined, isLoading: false }),
}));

jest.mock('../hooks', () => ({
  systemTemplateKeys: { versionDetail: jest.fn() },
  useTemplateVersions: () => ({ data: [{ versionNumber: 2, createdAt: '2026-11-18T00:00:00Z' }], isLoading: false }),
  useRollbackTemplate: () => {
    const [isPending, setIsPending] = useState(false);
    return {
      isPending,
      async mutateAsync(input: unknown) {
        setIsPending(true);
        try {
          await mockRollback(input);
        } finally {
          setIsPending(false);
        }
      },
    };
  },
  useResetTemplate: () => ({ isPending: false, mutateAsync: jest.fn() }),
}));

describe('VersionHistory title alignment', () => {
  it('centers the version history sheet title without changing its accessible name', () => {
    render(<VersionHistory templateKey="test-template" />);
    fireEvent.click(screen.getByRole('button', { name: '버전 기록' }));

    const title = screen.getByRole('heading', { name: '버전 기록' });
    expect(title).toHaveClass('text-center');
    expect(title).not.toHaveClass('text-left');
    expect(title.parentElement).toHaveClass('text-center');
    expect(screen.getByRole('dialog', { name: '버전 기록' })).toBeInTheDocument();
  });
});

it('shows the version timestamp in Korea time in the history and preview', () => {
  render(<VersionHistory templateKey="test-template" />);
  fireEvent.click(screen.getByRole('button', { name: '버전 기록' }));
  const history = screen.getByRole('dialog', { name: '버전 기록' });
  expect(within(history).getByText('2026.11.18 09:00')).toBeInTheDocument();

  fireEvent.click(within(history).getByTitle('미리보기'));
  const preview = screen.getByRole('dialog', { name: '버전 2 미리보기' });
  expect(within(preview).getByText('2026.11.18 09:00')).toBeInTheDocument();
});

it('shows the last rollback text and labels until exit, then opens reset with its own copy', () => {
  const original = window.getComputedStyle.bind(window);
  const style = jest.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    const computed = original(element);
    if (element.getAttribute('data-component') === 'mobile_system-templates_version-history_confirm-modal') {
      // Radix reads a live animation name in the browser. JSDOM returns a snapshot.
      Object.defineProperty(computed, 'animationName', {
        get: () => element.getAttribute('data-state') === 'closed' ? 'test-exit' : 'none',
      });
    }
    return computed;
  });
  try {
    render(<VersionHistory templateKey="test-template" />);
    fireEvent.click(screen.getByRole('button', { name: '버전 기록' }));
    const resetButton = screen.getByRole('button', { name: '기본값으로 초기화' });
    fireEvent.click(screen.getByTitle('이 버전으로 복원'));
    const rollback = screen.getByRole('dialog', { name: '버전 복원' });
    const rollbackText = '버전 2으로 복원하시겠습니까? 현재 내용은 새 버전으로 저장됩니다.';
    expect(rollback).toHaveAccessibleDescription(rollbackText);
    expect(within(rollback).getByText(rollbackText)).toHaveClass('text-balance');
    fireEvent.click(within(rollback).getByRole('button', { name: '취소' }));
    expect(rollback).toBeInTheDocument();
    expect(rollback).toHaveAttribute('data-state', 'closed');
    expect(within(rollback).getByText(rollbackText)).toBeInTheDocument();
    expect(within(rollback).getByText('복원').closest('button')).toHaveAttribute('data-variant', 'default');

    fireEvent.click(resetButton);
    const reset = screen.getByRole('dialog', { name: '기본값 초기화' });
    const resetText = '기본값으로 초기화하시겠습니까? 현재 내용은 새 버전으로 저장됩니다.';
    expect(reset).toHaveAccessibleDescription(resetText);
    expect(within(reset).getByText(resetText)).toHaveClass('text-balance');
    expect(within(reset).getByRole('button', { name: '초기화' })).toHaveAttribute('data-variant', 'destructive');
  } finally {
    style.mockRestore();
  }
});

it('keeps confirmation open on Escape and Cancel while applying a rollback', async () => {
  let finishRollback!: () => void;
  mockRollback.mockImplementationOnce(() => new Promise<void>((resolve) => { finishRollback = resolve; }));
  render(<VersionHistory templateKey="test-template" />);
  fireEvent.click(screen.getByRole('button', { name: '버전 기록' }));
  fireEvent.click(screen.getByTitle('이 버전으로 복원'));

  const dialog = screen.getByRole('dialog', { name: '버전 복원' });
  const cancel = within(dialog).getByRole('button', { name: '취소' });
  fireEvent.click(within(dialog).getByRole('button', { name: '복원' }));
  expect(mockRollback).toHaveBeenCalledWith({ key: 'test-template', versionNumber: 2 });
  expect(dialog).toHaveAttribute('aria-busy', 'true');
  expect(cancel).toBeDisabled();

  fireEvent.click(cancel);
  expect(dialog).toHaveAttribute('data-state', 'open');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(dialog).toBeInTheDocument();
  expect(dialog).toHaveAttribute('data-state', 'open');

  await act(async () => finishRollback());
  expect(dialog).not.toBeInTheDocument();
});
