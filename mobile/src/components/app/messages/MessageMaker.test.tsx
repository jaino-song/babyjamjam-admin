import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { MessagesPermissionGuard } from '@/app/(shell)/messages/MessagesPermissionGuard';
import { settingsApi } from '@/services/api';

import { useGetAuthUser } from '@/hooks/useGetAuthUser';
import { useSystemTemplates } from '@/features/system-templates/hooks/useSystemTemplates';
import { useMessageTemplates } from '@/hooks/use-message-templates';
import { useBankAccountInfos, useVoucherPriceInfos } from '@/hooks/useVoucherData';
import { api } from '@/lib/api/client';
import { MessageMaker } from './MessageMaker';
import type { SystemTemplate } from '@/features/system-templates/types';
import type { MessageTemplate } from '@/lib/template/types';

jest.mock('next/navigation', () => ({ usePathname: () => '/messages/compose', useRouter: () => ({ push: jest.fn(), replace: jest.fn() }) }));
jest.mock('@/services/api', () => ({ settingsApi: { getMessageSenderApproval: jest.fn() } }));
jest.mock('@/hooks/useGetAuthUser', () => ({ useGetAuthUser: jest.fn() }));
jest.mock('@/features/system-templates/hooks/useSystemTemplates', () => ({ useSystemTemplates: jest.fn() }));
jest.mock('@/hooks/use-message-templates', () => ({ useMessageTemplates: jest.fn() }));
jest.mock('@/hooks/useVoucherData', () => ({ useBankAccountInfos: jest.fn(), useVoucherPriceInfos: jest.fn() }));
jest.mock('@/hooks/useClients', () => ({ useAllClients: () => { throw new Error('Customer queries forbidden in maker'); } }));
jest.mock('@/lib/api/client', () => ({ api: { get: jest.fn(), post: jest.fn(), patch: jest.fn() } }));

const systemFixture = (key: string, name: string, content: string, group = 'mother', groupLabel = '서버 산모 그룹'): SystemTemplate => ({
  id: key, templateKey: key, name, content, group, groupLabel, description: '', createdAt: '', updatedAt: '',
  requiredVariables: [{ key: 'name', label: '성함', required: true, type: 'string' }], customVariables: [],
}) as SystemTemplate;
const fixtures = [
  systemFixture('CAREGIVER_SERVICE_START_NOTICE', '서버 제공인력 안내', '', 'provider', '서버 제공인력 그룹'),
  systemFixture('INFO', '서비스 내용', '안내 {{name}} {{link}}'),
  systemFixture('PRICE_INFO', '비용 안내', '{{name}} {{type}} {{duration}} {{fullPrice}} {{bankName}}'),
];
const query = <T,>(data: T) => ({ data, isLoading: false, isFetching: false, isError: false, isPlaceholderData: false, refetch: jest.fn().mockResolvedValue({ data, isError: false }) });
const mockSystem = jest.mocked(useSystemTemplates);
const mockUser = jest.mocked(useMessageTemplates);
const mockAuth = jest.mocked(useGetAuthUser);
let systemState: ReturnType<typeof query<SystemTemplate[]>>;
let userState: ReturnType<typeof query<MessageTemplate[]>>;
let branch = 'QA-branch-a';
const renderMaker = () => render(<MessageMaker data-component="mobile_messages-compose_page" />);
async function waitForEditableBody() {
  return waitFor(() => {
    const body = screen.getByLabelText('메시지 본문');
    expect(body).toBeEnabled();
    return body;
  });
}
async function chooseTemplate(name: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('combobox', { name: /템플릿 선택/ }));
  await user.click(await screen.findByRole('option', { name }));
}

describe('MessageMaker', () => {
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', { configurable: true, value: () => false });
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: () => undefined });
    Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', { configurable: true, value: () => undefined });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => undefined });
  });
  beforeEach(() => {
    jest.clearAllMocks(); branch = 'QA-branch-a';
    systemState = query(fixtures);
    userState = query([{ id: 'PRICE_INFO', name: '사용자 안내', content: '{{name}} {{note}}', variables: [{ key: 'name', label: '사용자 성함', type: 'text', required: false }, { key: 'note', label: '사용자 메모', type: 'text', required: true }], createdAt: '', updatedAt: '' }]);
    mockAuth.mockImplementation(() => query({ branchId: branch, role: 'owner' }) as unknown as ReturnType<typeof useGetAuthUser>);
    mockSystem.mockImplementation(() => systemState as unknown as ReturnType<typeof useSystemTemplates>);
    mockUser.mockImplementation(() => userState as unknown as ReturnType<typeof useMessageTemplates>);
    jest.mocked(useVoucherPriceInfos).mockReturnValue(query([]) as unknown as ReturnType<typeof useVoucherPriceInfos>);
    jest.mocked(useBankAccountInfos).mockReturnValue(query([]) as unknown as ReturnType<typeof useBankAccountInfos>);
  });
  it.each(['denied', 'loading'] as const)('allows template, variable, body and copy through the real guard while sender approval is %s', async (status) => {
    const user = userEvent.setup();
    const writeText = jest.fn().mockResolvedValue(undefined);
    const approval = { isApproved: false, approvalStatus: 'not_requested' as const, canRequest: true, requestedAt: null, approvedAt: null };
    let resolveApproval!: (value: typeof approval) => void;
    jest.mocked(settingsApi.getMessageSenderApproval).mockImplementation(() => new Promise<typeof approval>(resolve => {
      resolveApproval = resolve;
    }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><MessagesPermissionGuard>
      <MessageMaker data-component="mobile_messages-compose_page" />
    </MessagesPermissionGuard></QueryClientProvider>);
    await waitFor(() => expect(settingsApi.getMessageSenderApproval).toHaveBeenCalledTimes(1));
    if (status === 'denied') await act(async () => { resolveApproval(approval); });
    await waitForEditableBody();
    await chooseTemplate('사용자 안내');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await user.type(screen.getByRole('textbox', { name: /사용자 성함/ }), 'QA-제작');
    await user.type(screen.getByRole('textbox', { name: /사용자 메모/ }), 'QA-메모');
    const body = screen.getByLabelText('메시지 본문');
    expect(body).toHaveValue('QA-제작 QA-메모');
    await user.clear(body);
    await user.type(body, 'QA-수동 제작');
    await user.click(screen.getByRole('button', { name: '복사' }));
    expect(writeText).toHaveBeenCalledWith('QA-수동 제작');
    expect(screen.getByRole('button', { name: '메시지 제작' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '설정' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '전송하기' })).toBeDisabled();
    expect(screen.queryByText('메시지 전송 권한이 필요합니다.')).not.toBeInTheDocument();
    if (status === 'loading') {
      await act(async () => { resolveApproval(approval); });
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.getByLabelText('메시지 본문')).toBe(body);
      expect(body).toHaveValue('QA-수동 제작');
      expect(screen.getByRole('textbox', { name: /사용자 성함/ })).toHaveValue('QA-제작');
    }
    expect(screen.queryByLabelText(/휴대 전화번호|수신자/)).not.toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
    expect(api.patch).not.toHaveBeenCalled();
    queryClient.clear();
  });
  it.each([
    ['loading', { isLoading: true, isError: false }, '지점 정보를 확인하는 중'],
    ['missing', { isLoading: false, isError: false }, '지점 정보를 확인해 주세요.'],
    ['error', { isLoading: false, isError: true }, '지점 정보를 확인해 주세요.'],
  ] as const)('keeps branch guidance and does not load the catalog when branch is %s', (_label, flags, guidance) => {
    const refetch = jest.fn();
    mockAuth.mockReturnValue({ ...query(undefined), ...flags, refetch } as unknown as ReturnType<typeof useGetAuthUser>);
    renderMaker();
    expect(screen.getByRole('status')).toHaveTextContent(guidance);
    if (flags.isLoading) {
      const body = screen.getByLabelText('메시지 본문');
      expect(body).toBeDisabled();
      expect(body).toHaveValue('');
    } else {
      expect(screen.queryByLabelText('메시지 본문')).not.toBeInTheDocument();
    }
    expect(mockSystem).not.toHaveBeenCalled();
    expect(mockUser).not.toHaveBeenCalled();
    expect(useBankAccountInfos).not.toHaveBeenCalled();
    if (flags.isError) {
      fireEvent.click(screen.getByRole('button', { name: '지점 정보 다시 시도' }));
      expect(refetch).toHaveBeenCalledTimes(1);
    }
  });
  it('defaults to maker and PRICE_INFO with plain name and no recipient or send effects', async () => {
    const { container } = renderMaker();
    await waitForEditableBody();
    expect(screen.getByRole('button', { name: '메시지 제작' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('combobox', { name: /템플릿 선택/ })).toHaveTextContent('비용 안내');
    const name = screen.getByRole('textbox', { name: /성함/ });
    expect(name.tagName).toBe('INPUT');
    fireEvent.change(name, { target: { value: 'QA-입력' } });
    expect((screen.getByLabelText('메시지 본문') as HTMLTextAreaElement).value).toContain('QA-입력');
    expect(screen.queryByLabelText(/휴대 전화번호|수신자/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /즉시 발송|예약 발송/ })).not.toBeInTheDocument();
    expect(container.querySelector('[data-source-component="ClientAutocomplete"]')).toBeNull();
    expect(api.get).not.toHaveBeenCalled(); expect(api.post).not.toHaveBeenCalled(); expect(api.patch).not.toHaveBeenCalled();
    const labels = [...container.querySelectorAll('[data-source-component="MakerField"] label')].map(label => label.textContent);
    expect(labels.indexOf('서비스 기간')).toBeLessThan(labels.indexOf('바우처 연도'));
    expect(labels.indexOf('바우처 연도')).toBeLessThan(labels.indexOf('지역'));
  });
  it('preserves server order and group labels and permits empty provider, user and custom templates', async () => {
    renderMaker(); await waitForEditableBody();
    const user = userEvent.setup();
    await user.click(screen.getByRole('combobox', { name: /템플릿 선택/ }));
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['서버 제공인력 안내', '서비스 내용', '비용 안내', '사용자 안내', '직접 작성']);
    expect(screen.getByText('서버 제공인력 그룹')).toHaveAttribute('data-slot', 'template-group-label');
    expect(document.querySelector('[data-slot="template-group-separator"]')).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: '서버 제공인력 안내' }));
    expect(screen.getByLabelText('메시지 본문')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('메시지 본문'), { target: { value: '빈 양식 편집' } });
    expect(screen.getByLabelText('메시지 본문')).toHaveValue('빈 양식 편집');
    await chooseTemplate('사용자 안내');
    expect(screen.getByRole('textbox', { name: /사용자 성함/ })).toHaveAttribute('aria-required', 'false');
    expect(screen.getByRole('textbox', { name: /사용자 메모/ })).toHaveAttribute('aria-required', 'true');
    await chooseTemplate('직접 작성');
    expect(screen.getByLabelText('메시지 본문')).toHaveValue('');
  });
  it('preserves the selected template, variables and manual body through same-branch auth refresh and retained-data error', async () => {
    const view = renderMaker();
    await waitForEditableBody();
    await chooseTemplate('사용자 안내');
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox', { name: /사용자 성함/ }), 'QA-작성자');
    await user.type(screen.getByRole('textbox', { name: /사용자 메모/ }), 'QA-메모');
    const body = screen.getByLabelText('메시지 본문');
    await user.clear(body);
    await user.type(body, 'QA-수동 본문');
    for (const flags of [
      { isFetching: true, isError: false },
      { isFetching: false, isError: true },
      { isFetching: false, isError: false },
    ]) {
      mockAuth.mockReturnValue({ ...query({ branchId: branch, role: 'owner' }), ...flags } as unknown as ReturnType<typeof useGetAuthUser>);
      view.rerender(<MessageMaker data-component="mobile_messages-compose_page" />);
      expect(screen.getByLabelText('메시지 본문')).toBe(body);
      expect(body).toHaveValue('QA-수동 본문');
      expect(screen.getByRole('textbox', { name: /사용자 성함/ })).toHaveValue('QA-작성자');
      expect(screen.getByRole('textbox', { name: /사용자 메모/ })).toHaveValue('QA-메모');
      expect(screen.getByRole('combobox', { name: /템플릿 선택/ })).toHaveTextContent('사용자 안내');
    }
    expect(userState.refetch).toHaveBeenCalledTimes(1);
  });
  it.each([['Namdonggu', '남동구'], ['QA-unknown-area', 'QA-unknown-area']])('displays the area label for %s and renders it in the body', async (area, label) => {
    systemState = query([systemFixture('PRICE_INFO', '비용 안내', '{{area}} {{bankName}} {{accNum}}')]);
    jest.mocked(useBankAccountInfos).mockReturnValue(query([
      { area, bankName: 'QA-fictional-bank', accNum: 'QA-fictional-account' },
    ]) as unknown as ReturnType<typeof useBankAccountInfos>);
    renderMaker();
    await waitForEditableBody();
    const user = userEvent.setup();
    await user.click(screen.getByRole('combobox', { name: 'area' }));
    await user.click(await screen.findByRole('option', { name: label }));
    expect(screen.getByRole('combobox', { name: 'area' })).toHaveTextContent(label);
    expect(screen.getByLabelText('메시지 본문')).toHaveValue(`${label} QA-fictional-bank QA-fictional-account`);
  });
  it('shows loading and stale catalog errors without an editable or copyable old body and retries', async () => {
    const view = renderMaker(); await waitForEditableBody();
    systemState = { ...systemState, isError: true };
    view.rerender(<MessageMaker data-component="mobile_messages-compose_page" />);
    expect(screen.getByRole('alert')).toHaveTextContent('템플릿을 불러오지 못했습니다');
    expect(screen.queryByLabelText('메시지 본문')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '복사' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '템플릿 다시 시도' }));
    await waitFor(() => expect(systemState.refetch).toHaveBeenCalledTimes(1));
    systemState = { ...systemState, isError: false, isLoading: true };
    view.rerender(<MessageMaker data-component="mobile_messages-compose_page" />);
    expect(screen.getByRole('status')).toHaveTextContent('템플릿을 불러오는 중');
    expect(screen.getByLabelText('메시지 본문')).toBeDisabled();
    expect(screen.getByLabelText('메시지 본문')).toHaveValue('');
    expect(screen.getByRole('button', { name: '복사' })).toBeDisabled();
    systemState = { ...systemState, isLoading: false };
    view.rerender(<MessageMaker data-component="mobile_messages-compose_page" />);
    expect(await waitForEditableBody()).toHaveValue(fixtures[2].content);
  });
  it('settles an empty catalog to direct composition and otherwise selects first server entry', async () => {
    systemState = query([]);
    const view = renderMaker();
    expect(await waitForEditableBody()).toHaveValue('');
    expect(screen.getByRole('combobox', { name: /템플릿 선택/ })).toHaveTextContent('직접 작성');
    branch = 'QA-branch-b'; systemState = query([fixtures[0], fixtures[1]]);
    view.rerender(<MessageMaker data-component="mobile_messages-compose_page" />);
    await waitForEditableBody();
    expect(screen.getByRole('combobox', { name: /템플릿 선택/ })).toHaveTextContent('서버 제공인력 안내');
  });
  it('clears the whole editing session on branch transition and waits for user-template revalidation', async () => {
    const view = renderMaker();
    const previousBody = await waitForEditableBody();
    fireEvent.change(previousBody, { target: { value: 'QA-이전 지점 본문' } });
    branch = 'QA-branch-b';
    let resolve!: (value: { isError: boolean }) => void;
    userState.refetch.mockImplementation(() => new Promise(done => { resolve = done; }));
    systemState = query([systemFixture('INFO', '새 지점 안내', '{{name}} 새 지점')]);
    view.rerender(<MessageMaker data-component="mobile_messages-compose_page" />);
    const pendingBody = screen.getByLabelText('메시지 본문');
    expect(pendingBody).not.toBe(previousBody);
    expect(pendingBody).toBeDisabled();
    expect(pendingBody).toHaveValue('');
    expect(screen.getByRole('button', { name: '복사' })).toBeDisabled();
    await waitFor(() => expect(userState.refetch).toHaveBeenCalledTimes(2));
    resolve({ isError: false });
    expect(await waitForEditableBody()).toBe(pendingBody);
    expect(pendingBody).toHaveValue('{{name}} 새 지점');
    expect(screen.getByRole('textbox', { name: /성함/ })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: /템플릿 선택/ })).toHaveTextContent('새 지점 안내');
  });
});
