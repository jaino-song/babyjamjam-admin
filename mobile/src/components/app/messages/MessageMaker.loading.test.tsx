import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { useGetAuthUser } from '@/hooks/useGetAuthUser';
import { MAX_MAKER_BODY } from '@/features/message-maker/model';
import { useSystemTemplates } from '@/features/system-templates/hooks/useSystemTemplates';
import type { SystemTemplate } from '@/features/system-templates/types';
import { useMessageTemplates } from '@/hooks/use-message-templates';
import { useBankAccountInfos, useVoucherPriceInfos, type BankAccountInfo, type VoucherPriceInfo } from '@/hooks/useVoucherData';
import styles from '@/app/(shell)/messages/new/page.module.css';

import { MessageMaker } from './MessageMaker';

jest.mock('next/navigation', () => ({ usePathname: () => '/messages/compose', useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/hooks/useGetAuthUser', () => ({ useGetAuthUser: jest.fn() }));
jest.mock('@/features/system-templates/hooks/useSystemTemplates', () => ({ useSystemTemplates: jest.fn() }));
jest.mock('@/hooks/use-message-templates', () => ({ useMessageTemplates: jest.fn() }));
jest.mock('@/hooks/useVoucherData', () => ({ useBankAccountInfos: jest.fn(), useVoucherPriceInfos: jest.fn() }));

const query = <T,>(data: T, loading = false, fetching = false) => ({
  data, isLoading: loading, isFetching: fetching, isError: false, isPlaceholderData: false,
  refetch: jest.fn().mockResolvedValue({ data, isError: false }),
});
const template = {
  id: 'PRICE_INFO', templateKey: 'PRICE_INFO', name: '비용 안내', content: '{{type}} {{duration}} {{bankName}}',
  group: 'mother', groupLabel: '산모', description: '', createdAt: '', updatedAt: '',
  requiredVariables: [
    { key: 'type', label: '바우처 유형', required: true, type: 'string' },
    { key: 'duration', label: '서비스 기간', required: true, type: 'string' },
  ], customVariables: [],
} as SystemTemplate;

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', { configurable: true, value: () => false });
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: () => undefined });
  Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', { configurable: true, value: () => undefined });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => undefined });
});

beforeEach(() => {
  jest.mocked(useGetAuthUser).mockReturnValue(query({ branchId: 'QA-branch', role: 'owner' }) as unknown as ReturnType<typeof useGetAuthUser>);
  jest.mocked(useSystemTemplates).mockReturnValue(query([template]) as unknown as ReturnType<typeof useSystemTemplates>);
  jest.mocked(useMessageTemplates).mockReturnValue(query([]) as unknown as ReturnType<typeof useMessageTemplates>);
});

it("keeps the maker frame and body field mounted from branch loading through partial and complete catalogs", async () => {
  const auth = query<{ branchId: string; role: string } | undefined>(undefined, true);
  const catalog = query<SystemTemplate[] | undefined>(undefined, true);
  const userCatalog = query([]);
  let finishUserCatalog!: (result: { isError: boolean }) => void;
  userCatalog.refetch.mockImplementation(() => new Promise(resolve => { finishUserCatalog = resolve; }));
  jest.mocked(useGetAuthUser).mockReturnValue(auth as unknown as ReturnType<typeof useGetAuthUser>);
  jest.mocked(useSystemTemplates).mockReturnValue(catalog as unknown as ReturnType<typeof useSystemTemplates>);
  jest.mocked(useMessageTemplates).mockReturnValue(userCatalog as unknown as ReturnType<typeof useMessageTemplates>);
  jest.mocked(useVoucherPriceInfos).mockReturnValue(query([]) as unknown as ReturnType<typeof useVoucherPriceInfos>);
  jest.mocked(useBankAccountInfos).mockReturnValue(query([]) as unknown as ReturnType<typeof useBankAccountInfos>);
  const maker = <MessageMaker data-component="mobile_messages-compose_page" />;
  const { container, rerender } = render(maker);
  const scrollSurface = container.querySelector('[data-slot="messages-content"]');
  expect(scrollSurface).toHaveClass(styles.messagesContent);
  const css = readFileSync(join(process.cwd(), 'src/app/(shell)/messages/new/page.module.css'), 'utf8');
  expect(css).toMatch(/\.messagesContent\s*\{[^}]*scrollbar-gutter:\s*stable\s*;/);

  const card = container.querySelector('[data-source-component="ListCard"]');
  const cardScroll = container.querySelector('[data-source-component="ListCardBody"]');
  const body = container.querySelector('[data-slot="unified-form-card-content"]');
  const nav = screen.getByRole("navigation", { name: "메시지 기능" });
  expect(within(nav).getByRole("button", { name: "메시지 제작" })).toBeVisible();
  expect(screen.getByRole("status", { name: "지점 정보를 확인하는 중" })).toBeInTheDocument();
  const label = screen.getByText("메시지 본문");
  const textarea = screen.getByRole("textbox", { name: "메시지 본문" });
  const field = textarea.parentElement!;
  const bodySection = field.parentElement!;
  const copy = screen.getByRole("button", { name: "복사" });
  expect(label).toBeVisible();
  expect(label).toHaveAttribute("for", "maker-body");
  expect(textarea.tagName).toBe("TEXTAREA");
  expect(textarea).toHaveAttribute("id", "maker-body");
  expect(textarea).toHaveAttribute("rows", "12");
  expect(textarea).toHaveAttribute("maxlength", String(MAX_MAKER_BODY));
  expect(textarea).toHaveAttribute("aria-describedby", "maker-body-message");
  expect(textarea).toHaveAttribute("data-slot", "message-field-textarea");
  expect(field).toHaveAttribute("data-slot", "message-field");
  expect(field).toHaveAttribute("data-source-component", "MsgField");
  expect(field).toHaveAttribute("data-component", `${bodySection.dataset.component}_field`);
  expect(textarea).toHaveAttribute("data-component", `${field.dataset.component}_textarea`);
  const fieldClass = field.className;
  const textareaClass = textarea.className;
  expect(textarea).toBeDisabled();
  expect(textarea).toHaveValue("");
  expect(copy).toBeDisabled();
  expect(useBankAccountInfos).not.toHaveBeenCalled();

  auth.isLoading = false;
  auth.data = { branchId: "QA-branch", role: "owner" };
  rerender(<MessageMaker data-component="mobile_messages-compose_page" />);
  expect(screen.getByRole("status", { name: "템플릿을 불러오는 중" })).toBeInTheDocument();
  expect(container.querySelector('[data-slot="unified-form-card-content"]')).toBe(body);
  expect(screen.getByRole("textbox", { name: "메시지 본문" })).toBe(textarea);

  catalog.data = [template];
  catalog.isLoading = false;
  rerender(<MessageMaker data-component="mobile_messages-compose_page" />);
  expect(container.querySelector('[data-slot="messages-content"]')).toBe(scrollSurface);
  expect(screen.getByRole("status", { name: "템플릿을 불러오는 중" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "메시지 본문" })).toBe(textarea);
  expect(textarea).toBeDisabled();
  expect(textarea).toHaveValue("");
  expect(copy).toBeDisabled();
  expect(screen.queryByRole("combobox", { name: /바우처 유형/ })).not.toBeInTheDocument();
  expect(useBankAccountInfos).not.toHaveBeenCalled();

  await act(async () => { finishUserCatalog({ isError: false }); });
  expect(screen.getByRole("textbox", { name: "메시지 본문" })).toBe(textarea);
  expect(textarea.parentElement).toBe(field);
  expect(field.parentElement).toBe(bodySection);
  expect(field.className).toBe(fieldClass);
  expect(textarea.className).toBe(textareaClass);
  expect(textarea).toBeEnabled();
  expect(textarea).toHaveValue(template.content);
  expect(copy).toBeEnabled();
  const voucherType = screen.getByRole("combobox", { name: /바우처 유형/ });
  expect(voucherType).toBeEnabled();
  expect(container.querySelector('[data-slot="messages-content"]')).toBe(scrollSurface);
  expect(cardScroll).toContainElement(textarea);
  expect(cardScroll).toContainElement(voucherType);
  expect(bodySection.compareDocumentPosition(voucherType) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(container.querySelector('[data-source-component="ListCard"]')).toBe(card);
  expect(container.querySelector('[data-slot="unified-form-card-content"]')).toBe(body);
  expect(screen.getByRole("navigation", { name: "메시지 기능" })).toBe(nav);

  const user = userEvent.setup();
  screen.getByRole('combobox', { name: /템플릿 선택/ }).focus();
  await user.tab();
  expect(copy).toHaveFocus();
  await user.tab();
  expect(textarea).toHaveFocus();
  await user.type(textarea, 'QA-본문');
  expect(textarea).toHaveValue(`${template.content}QA-본문`);
  await user.tab();
  expect(voucherType).toHaveFocus();
});

it.each(['initial', 'refresh'] as const)('uses single inline statuses for price and account %s loading, then restores empty rows and loaded controls', async (phase) => {
  const prices = query<VoucherPriceInfo[]>([], phase === 'initial', phase === 'refresh');
  const accounts = query<BankAccountInfo[]>([], phase === 'initial', phase === 'refresh');
  jest.mocked(useVoucherPriceInfos).mockReturnValue(prices as unknown as ReturnType<typeof useVoucherPriceInfos>);
  jest.mocked(useBankAccountInfos).mockReturnValue(accounts as unknown as ReturnType<typeof useBankAccountInfos>);
  const view = render(<MessageMaker data-component="mobile_messages-compose_page" />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('combobox', { name: /바우처 유형/ }));
  await user.click(await screen.findByRole('option', { name: 'A가-1형' }));

  const rows = [
    { label: '비용 정보를 불러오는 중', empty: '선택한 유형과 연도의 비용 정보가 없습니다.', retry: '비용 정보 다시 시도' },
    { label: '계좌 정보를 불러오는 중', empty: '등록된 계좌 정보가 없습니다.', retry: '계좌 정보 다시 시도' },
  ].map(({ label, ...expected }) => {
    const status = screen.getByRole('status', { name: label });
    expect(status).toHaveAttribute('data-slot', 'loading-state');
    expect(status.tagName).toBe('SPAN');
    expect(status.querySelector('.sr-only')).toHaveTextContent(label);
    expect(status.querySelector('[data-slot="spinner"]')).toHaveAttribute('aria-hidden', 'true');
    const row = status.parentElement!;
    expect(row).not.toHaveAttribute('role');
    expect(within(row).getAllByRole('status')).toHaveLength(1);
    return { row, label, ...expected };
  });

  prices.isLoading = accounts.isLoading = false;
  prices.isFetching = accounts.isFetching = false;
  view.rerender(<MessageMaker data-component="mobile_messages-compose_page" />);
  for (const { row, label, empty, retry } of rows) {
    expect(screen.queryByRole('status', { name: label })).not.toBeInTheDocument();
    expect(row.querySelector('[data-slot="loading-state"]')).toBeNull();
    expect(row).toHaveAttribute('role', 'status');
    expect(row).toHaveTextContent(empty);
    expect(within(row).getByRole('button', { name: retry })).toBeEnabled();
  }

  prices.data = [{ id: 1, type: 'A가1형', duration: '5', fullPrice: '100', grant: '60', actualPrice: '40' }];
  accounts.data = [{ area: 'Namdonggu', bankName: 'QA-bank', accNum: 'QA-account' }];
  view.rerender(<MessageMaker data-component="mobile_messages-compose_page" />);
  for (const { row } of rows) expect(row).not.toBeInTheDocument();
  const duration = screen.getByRole('combobox', { name: /서비스 기간/ });
  const area = screen.getByRole('combobox', { name: '지역' });
  expect(duration).toBeEnabled();
  expect(area).toBeEnabled();
  duration.focus();
  await user.tab();
  expect(screen.getByRole('combobox', { name: '바우처 연도' })).toHaveFocus();
  await user.tab();
  expect(area).toHaveFocus();
  await user.click(duration);
  expect(await screen.findByRole('option', { name: '5일' })).toBeInTheDocument();
});
