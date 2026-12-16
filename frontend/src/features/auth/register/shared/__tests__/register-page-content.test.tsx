import { createProblemDetails } from "@babyjamjam/shared";
import { AxiosError } from "axios";
import { startTransition, StrictMode, useEffect, useLayoutEffect, useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { api } from "@/lib/api/client";
import { authApi } from "@/services/api";

import { expectNoFieldMessageBelowControl } from "@/test-utils/field-message-slot";

import { RegisterPageContent } from "../register-page-content";

const mockReplace = jest.fn();

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace }),
}));

jest.mock("@/lib/api/client", () => ({
  api: {
    get: jest.fn(),
  },
}));

jest.mock("@/services/api", () => ({
  authApi: {
    getBranches: jest.fn(),
    checkEmailExists: jest.fn(),
    register: jest.fn(),
    verifyRegisterLink: jest.fn(),
  },
}));

const mockApiGet = api.get as jest.MockedFunction<typeof api.get>;
const mockCheckEmailExists = authApi.checkEmailExists as jest.MockedFunction<typeof authApi.checkEmailExists>;

const slotOf = (container: HTMLElement, fieldId: string) => container.querySelector(`#${fieldId}-error`);

function renderRegister(strictMode = false) {
  const form = <RegisterPageContent variant="desktop" />;
  return render(strictMode ? <StrictMode>{form}</StrictMode> : form);
}

async function goToPersonalStep(container: HTMLElement) {
  mockCheckEmailExists.mockResolvedValue({ exists: false });
  fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "hong@example.com" } });
  fireEvent.change(screen.getByLabelText("이름"), { target: { value: "홍길동" } });
  fireEvent.change(screen.getByLabelText("비밀번호", { selector: "input" }), { target: { value: "Passw0rd!x" } });
  fireEvent.change(screen.getByLabelText("비밀번호 확인"), { target: { value: "Passw0rd!x" } });
  const next = screen.getByRole("button", { name: "다음" });
  await waitFor(() => expect(next).not.toBeDisabled());
  fireEvent.click(next);
  await screen.findByLabelText("전화번호");
  expect(container.querySelector('[data-slot="field-error-message"]')).toBeNull();
}

describe("RegisterPageContent field messages", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockApiGet.mockResolvedValue({ data: { exists: false } });
  });

  it("shows only the password guidance on first render", () => {
    const { container } = renderRegister();

    expect(container.querySelector('[data-slot="field-error-message"]')).toBeNull();
    const messages = Array.from(container.querySelectorAll('[data-slot="field-message"]'));
    expect(messages.map((message) => message.textContent)).toEqual(["대·소문자·숫자·특수문자 8자+"]);
    expect(slotOf(container, "비밀번호")).toBe(messages[0]);
    expect(screen.getByLabelText("이메일")).not.toHaveAttribute("aria-invalid", "true");
    expectNoFieldMessageBelowControl(container);
  });

  it("measures layout height while an ancestor transform shrinks the bounding rectangle", async () => {
    const offsetHeight = jest.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(465);
    const boundingRect = jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 500, bottom: 441.69, width: 500, height: 441.69, toJSON: () => ({}),
    });
    try {
      const { container } = renderRegister();
      await waitFor(() => expect(container.querySelector('[data-component="desktop_auth_register_body-viewport"]')).toHaveStyle({ height: "465px" }));
    } finally {
      offsetHeight.mockRestore();
      boundingRect.mockRestore();
    }
  });

  it("renders the existing-email note after the input with its own description id and an empty slot", async () => {
    mockCheckEmailExists.mockResolvedValue({ exists: true });
    const { container } = renderRegister();
    const input = screen.getByLabelText("이메일");
    const group = container.querySelector('[data-component="desktop_auth_register_step-fields_email-group"]');
    expect(group).toContainElement(input);
    fireEvent.change(input, { target: { value: "existing@example.com" } });
    const note = await screen.findByRole("note");
    expect(note.textContent).toBe("이미 등록된 이메일이에요. 카카오로 가입한 계정이라면 계속 진행해 비밀번호 로그인을 추가할 수 있어요.");
    expect(note).toHaveAttribute("id", "register-email-note");
    expect(note).toHaveAttribute("data-component", "desktop_auth_register_step-fields_email-note");
    expect(note).toHaveAttribute("data-slot", "email-note");
    expect(note.closest('[data-component="desktop_auth_form-field_label-row"]')).toBeNull();
    expect(input.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note).not.toHaveClass("truncate");
    expect(note).not.toHaveClass("whitespace-nowrap");
    expect(note).toHaveClass("m-0", "text-muted-foreground", "text-[calc(12px*var(--glint-ui-text-scale,1))]");
    expect(input.getAttribute("aria-describedby")?.split(/\s+/)).toContain(note.id);
    expect(slotOf(container, "이메일")).toBeNull();
    expect(group).toContainElement(note);
    expect(input.parentElement?.nextElementSibling).toBe(note);
    expect(container.querySelector('[data-component="desktop_auth_register_step-fields_email-group"]')).toBe(group);
  });

  it("replaces the password guidance with the live requirement hint and, once cleared, the required error", () => {
    const { container } = renderRegister();
    const password = screen.getByLabelText("비밀번호", { selector: "input" });

    fireEvent.change(password, { target: { value: "abcdefgh" } });
    expect(slotOf(container, "비밀번호")).toHaveTextContent("대문자·숫자·특수문자 필요");

    // No uppercase letter: the form's schema would reject it, so it is not "ok".
    fireEvent.change(password, { target: { value: "abcdefg1!" } });
    expect(slotOf(container, "비밀번호")).toHaveTextContent("대문자 필요");
    expect(container).not.toHaveTextContent("사용할 수 있는 비밀번호예요");
    expect(container).not.toHaveTextContent("대·소문자·숫자·특수문자 8자+");

    fireEvent.change(password, { target: { value: "Passw0rd!x" } });
    expect(slotOf(container, "비밀번호")).toHaveTextContent("사용할 수 있는 비밀번호예요");

    fireEvent.change(password, { target: { value: "" } });
    expect(slotOf(container, "비밀번호")).toHaveTextContent("비밀번호를 입력해 주세요");
    expect(container).not.toHaveTextContent("대·소문자·숫자·특수문자 8자+");
    expectNoFieldMessageBelowControl(container);
  });

  it("shows a required message only after a field held a value and was cleared", () => {
    const { container } = renderRegister();
    const nameInput = screen.getByLabelText("이름");

    fireEvent.focus(nameInput);
    fireEvent.blur(nameInput);
    expect(slotOf(container, "이름")).toBeNull();

    fireEvent.change(nameInput, { target: { value: "홍" } });
    expect(slotOf(container, "이름")).toBeNull();
    fireEvent.change(nameInput, { target: { value: "" } });
    const slot = slotOf(container, "이름");
    expect(slot).toHaveTextContent("이름을 입력해 주세요");
    expect(slot).toHaveAttribute("data-slot", "field-error-message");
    expect(slot).toHaveAttribute("aria-live", "polite");
    expect(nameInput).toHaveAttribute("aria-invalid", "true");
    expect(nameInput).toHaveAttribute("aria-describedby", "이름-error");
  });

  it("keeps the email format error in the label-row slot", () => {
    const { container } = renderRegister();
    const emailInput = screen.getByLabelText("이메일");

    fireEvent.focus(emailInput);
    fireEvent.change(emailInput, { target: { value: "hong@domain" } });
    fireEvent.blur(emailInput);

    const slot = slotOf(container, "이메일");
    expect(slot).toHaveTextContent("이메일 주소를 확인해 주세요.");
    expect(slot?.closest('[data-component="desktop_auth_form-field_label-row"]')).not.toBeNull();
  });

  it("shows phone and birth date format messages on the personal step", async () => {
    const { container } = renderRegister();
    await goToPersonalStep(container);
    const phoneInput = screen.getByLabelText("전화번호");
    const birthDateInput = screen.getByLabelText("생년월일");

    expect(phoneInput).toHaveAttribute("placeholder", "010-1234-5678");
    expect(birthDateInput).toHaveAttribute("placeholder", "1958-03-03");

    fireEvent.focus(phoneInput);
    fireEvent.change(phoneInput, { target: { value: "010123" } });
    expect(slotOf(container, "전화번호")).toHaveTextContent("010-1234-5678 형식");
    expect(slotOf(container, "전화번호")).not.toHaveTextContent("입력해 주세요");
    fireEvent.blur(phoneInput);
    expect(slotOf(container, "전화번호")).toHaveTextContent("010-1234-5678로 입력해 주세요");
    expect(phoneInput).toHaveAttribute("aria-invalid", "true");

    fireEvent.focus(birthDateInput);
    fireEvent.change(birthDateInput, { target: { value: "195803" } });
    expect(birthDateInput).toHaveValue("1958-03");
    expect(slotOf(container, "생년월일")).toHaveTextContent("YYYY-MM-DD 형식");
    fireEvent.blur(birthDateInput);
    expect(slotOf(container, "생년월일")).toHaveTextContent("YYYY-MM-DD로 입력해 주세요");
    expect(screen.getByRole("button", { name: "회원가입" })).toBeDisabled();
  });

  it("accepts phone input without a duplicate-check status", async () => {
    const { container } = renderRegister();
    await goToPersonalStep(container);
    fireEvent.change(screen.getByLabelText("전화번호"), { target: { value: "01000006621" } });
    expect(slotOf(container, "전화번호")).toBeNull();
    expect(screen.getByLabelText("전화번호")).not.toHaveAttribute("aria-invalid", "true");
    expect(mockApiGet).not.toHaveBeenCalled();
  });
});

async function fillRegister(existingEmail = false, strictMode = false) {
  mockCheckEmailExists.mockResolvedValue({ exists: existingEmail });
  const rendered = renderRegister(strictMode);
  fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "existing@example.com" } });
  fireEvent.change(screen.getByLabelText("이름"), { target: { value: "홍길동" } });
  fireEvent.change(screen.getByLabelText("비밀번호", { selector: "input" }), { target: { value: "Passw0rd!x" } });
  fireEvent.change(screen.getByLabelText("비밀번호 확인"), { target: { value: "Passw0rd!x" } });
  await waitFor(() => expect(mockCheckEmailExists).toHaveBeenCalledWith("existing@example.com"));
  if (existingEmail) expect(await screen.findByText("이미 등록된 이메일이에요. 카카오로 가입한 계정이라면 계속 진행해 비밀번호 로그인을 추가할 수 있어요.")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "다음" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  fireEvent.change(await screen.findByLabelText("전화번호"), { target: { value: "01012345678" } });
  fireEvent.change(screen.getByLabelText("생년월일"), { target: { value: "19900101" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "회원가입" })); });
  return rendered;
}

it.each([true, false])("links an existing email with SMS (email verification %s)", async (emailVerificationRequired) => {
  jest.clearAllMocks();
  jest.mocked(authApi.register).mockResolvedValue({ success: true, linkVerificationRequired: true, linkChallengeToken: "challenge" });
  jest.mocked(authApi.verifyRegisterLink).mockResolvedValue({ success: true, code: "ACCOUNTS_LINKED", emailVerificationRequired });
  await fillRegister(true);
  fireEvent.change(await screen.findByLabelText("인증번호"), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "인증하고 계정 연결" }));
  expect(await screen.findByText("계정이 연결되었습니다!")).toBeInTheDocument();
  expect(authApi.verifyRegisterLink).toHaveBeenCalledWith("challenge", "123456");
  expect(screen.getByText(emailVerificationRequired ? "이메일 인증 후 로그인을 진행해 주세요." : "이제 이메일로도 로그인할 수 있어요.")).toBeInTheDocument();
});

it("returns an existing email to the first step after plain success", async () => {
  jest.clearAllMocks();
  jest.mocked(authApi.register).mockResolvedValue({ success: true });
  await fillRegister(true);
  expect(await screen.findByText("이미 등록된 이메일입니다. 로그인하거나 비밀번호 찾기를 이용해 주세요.")).toBeInTheDocument();
  expect(screen.queryByText("이미 등록된 이메일이에요. 카카오로 가입한 계정이라면 계속 진행해 비밀번호 로그인을 추가할 수 있어요.")).not.toBeInTheDocument();
  expect(screen.getByLabelText("이메일")).not.toHaveAttribute("aria-describedby", expect.stringContaining("register-email-note"));
  expect(screen.queryByText("회원가입 완료!")).not.toBeInTheDocument();
});

it.each([
  {
    name: "a verified 429 problem",
    status: 429,
    data: createProblemDetails({ code: "REQUEST_RATE_LIMITED", requestId: "test", status: 429 }),
    copy: "잠시 기다린 뒤 요청 상태를 확인해 주세요.",
  },
  {
    name: "a 429 without a problem body",
    status: 429,
    data: undefined,
    copy: "요청이 너무 많아요. 잠시 후 다시 시도해 주세요.",
  },
  {
    name: "a /code validation problem",
    status: 400,
    data: createProblemDetails({ code: "VALIDATION_FAILED", requestId: "test", status: 400, errors: [{ pointer: "/code", code: "INVALID_VALUE", detail: "Invalid value" }] }),
    copy: "인증번호가 맞지 않거나 만료됐어요. 다시 입력하거나 처음부터 진행해 주세요.",
  },
])("shows the code-check copy for $name", async ({ status, data, copy }) => {
  jest.clearAllMocks();
  jest.mocked(authApi.register).mockResolvedValue({ success: true, linkVerificationRequired: true, linkChallengeToken: "challenge" });
  jest.mocked(authApi.verifyRegisterLink).mockRejectedValue(new AxiosError("failure", undefined, undefined, undefined, { status, data } as never));
  await fillRegister(true);
  fireEvent.change(await screen.findByLabelText("인증번호"), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "인증하고 계정 연결" }));
  expect(await screen.findByText(copy)).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent(copy);
  expect(screen.queryByText("회원가입에 실패했어요.")).not.toBeInTheDocument();
});

it("returns from code verification to the personal fields with their values", async () => {
  jest.clearAllMocks();
  jest.mocked(authApi.register).mockResolvedValue({ success: true, linkVerificationRequired: true, linkChallengeToken: "challenge" });
  await fillRegister(true);
  await screen.findByLabelText("인증번호");
  fireEvent.click(screen.getByRole("button", { name: "정보 다시 입력" }));
  expect(await screen.findByLabelText("전화번호")).toHaveValue("010-1234-5678");
  expect(screen.getByLabelText("생년월일")).toHaveValue("1990-01-01");
  expect(screen.queryByLabelText("이메일")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("인증번호")).not.toBeInTheDocument();
});

it("shows a real /phone validation problem at the phone field", async () => {
  jest.clearAllMocks();
  const data = createProblemDetails({ code: "VALIDATION_FAILED", requestId: "test", status: 400, errors: [{ pointer: "/phone", code: "INVALID_VALUE", detail: "Invalid value" }] });
  jest.mocked(authApi.register).mockRejectedValue(new AxiosError("failure", undefined, undefined, undefined, { status: 400, data } as never));
  await fillRegister();
  expect(await screen.findByText("이미 등록된 전화번호예요. 다른 전화번호로 다시 시도해 주세요.")).toBeInTheDocument();
  expect(screen.getByLabelText("전화번호")).toHaveAttribute("aria-invalid", "true");
});

it.each([
  ["REQUIRED", "전화번호를 입력해 주세요"],
  ["INVALID_FORMAT", "010-1234-5678로 입력해 주세요"],
] as const)("shows the /phone %s validation copy without duplicate-phone copy", async (code, copy) => {
  jest.clearAllMocks();
  const data = createProblemDetails({ code: "VALIDATION_FAILED", requestId: "test", status: 400, errors: [{ pointer: "/phone", code, detail: "Invalid value" }] });
  jest.mocked(authApi.register).mockRejectedValue(new AxiosError("failure", undefined, undefined, undefined, { status: 400, data } as never));
  await fillRegister();
  const phone = screen.getByLabelText("전화번호");
  await waitFor(() => expect(document.getElementById(phone.getAttribute("aria-describedby") ?? "")?.textContent).toBe(copy));
  expect(phone).toHaveAttribute("aria-invalid", "true");
  expect(screen.queryByText("이미 등록된 전화번호예요. 다른 전화번호로 다시 시도해 주세요.")).not.toBeInTheDocument();
});

describe("email lookup identity on resubmission", () => {
  const duplicateError = "이미 등록된 이메일입니다. 로그인하거나 비밀번호 찾기를 이용해 주세요.";
  const existingNote = "이미 등록된 이메일이에요. 카카오로 가입한 계정이라면 계속 진행해 비밀번호 로그인을 추가할 수 있어요.";
  const answerByEmail = (email: string) => Promise.resolve({ exists: email === "existing@example.com" });

  beforeEach(() => {
    jest.clearAllMocks();
    mockCheckEmailExists.mockReset();
    // Freeze the 250 ms boundary so clicks cannot race the debounce on slow runners.
    jest.useFakeTimers();
    jest.mocked(authApi.register).mockResolvedValue({ success: true });
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    mockReplace.mockReset();
    jest.mocked(authApi.register).mockReset();
  });

  async function returnToDuplicateEmail() {
    await fillRegister(true);
    expect(await screen.findByText(duplicateError)).toBeInTheDocument();
    mockCheckEmailExists.mockImplementation(answerByEmail);
  }

  function editAndAdvance(email: string) {
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: email } });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(screen.getByLabelText("전화번호")).toHaveValue("010-1234-5678");
    expect(screen.getByLabelText("생년월일")).toHaveValue("1990-01-01");
  }

  async function submitAgain() {
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "회원가입" })); });
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  }

  async function prepareCompetingLookups() {
    jest.mocked(authApi.register).mockResolvedValueOnce({ success: false });
    const { unmount } = await fillRegister(false);
    expect(await screen.findByRole("alert")).toHaveTextContent("회원가입에 실패했어요.");
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    const direct = deferred<{ exists: boolean }>();
    const debounced = deferred<{ exists: boolean }>();
    mockCheckEmailExists
      .mockImplementationOnce(() => direct.promise)
      .mockImplementationOnce(() => debounced.promise);
    editAndAdvance("race@example.com");
    expect(mockCheckEmailExists).not.toHaveBeenCalledWith("race@example.com");
    return { direct, debounced, unmount };
  }

  function expectDuplicateAccountStep() {
    expect(screen.getByText(duplicateError)).toBeInTheDocument();
    expect(screen.getByLabelText("이메일")).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByLabelText("전화번호")).not.toBeInTheDocument();
    expect(screen.queryByText("회원가입 완료!")).not.toBeInTheDocument();
  }

  it.each(["direct", "403"] as const)("%s answer between the removing commit and passive cleanup does nothing", async (stage) => {
    // The host effect assigns this before the rendered form can be submitted.
    let leave!: () => void;
    const direct = deferred<{ exists: boolean }>();
    const registration = deferred<Awaited<ReturnType<typeof authApi.register>>>();
    const observedUnmount = deferred<void>();
    const routePassive = deferred<void>();
    const trace: string[] = [];
    mockCheckEmailExists.mockImplementationOnce(() => direct.promise);
    jest.mocked(authApi.register).mockImplementationOnce(() => {
      trace.push("register dispatched");
      return registration.promise;
    });
    mockReplace.mockImplementation(() => { trace.push("navigation"); });

    function Departure() {
      useLayoutEffect(() => {
        if (document.querySelector('button[type="submit"]')) throw new Error("register still in DOM");
        trace.push("register DOM removed");
        const end = Date.now() + 25;
        while (Date.now() < end) { /* Occupy this commit's scheduler slice. */ }
        if (stage === "direct") direct.resolve({ exists: false });
        else registration.reject(new AxiosError("failure", undefined, undefined, undefined, { status: 403, data: { code: "PENDING_APPROVAL" } } as never));
        observedUnmount.resolve();
      }, []);
      useEffect(() => {
        trace.push("new route passive effect");
        routePassive.resolve();
      }, []);
      return <main>Different route</main>;
    }

    function RouteHost() {
      const [isRegister, setIsRegister] = useState(true);
      useEffect(() => { leave = () => startTransition(() => setIsRegister(false)); }, []);
      return isRegister ? <RegisterPageContent variant="desktop" /> : <Departure />;
    }

    render(<RouteHost />);
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "commit@example.com" } });
    fireEvent.change(screen.getByLabelText("이름"), { target: { value: "홍길동" } });
    fireEvent.change(screen.getByLabelText("비밀번호", { selector: "input" }), { target: { value: "Passw0rd!x" } });
    fireEvent.change(screen.getByLabelText("비밀번호 확인"), { target: { value: "Passw0rd!x" } });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.change(screen.getByLabelText("전화번호"), { target: { value: "01012345678" } });
    fireEvent.change(screen.getByLabelText("생년월일"), { target: { value: "19900101" } });
    await submitAgain();
    if (stage === "403") {
      await act(async () => { direct.resolve({ exists: false }); });
      expect(trace).toEqual(["register dispatched"]);
      trace.length = 0;
    } else {
      expect(trace).toEqual([]);
    }

    jest.useRealTimers();
    const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const saved = testGlobal.IS_REACT_ACT_ENVIRONMENT;
    testGlobal.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      leave();
      await observedUnmount.promise;
      await routePassive.promise;
    } finally {
      testGlobal.IS_REACT_ACT_ENVIRONMENT = saved;
      jest.useFakeTimers();
    }
    expect(trace).toEqual(["register DOM removed", "new route passive effect"]);
  });

  it.each(["rejects", "resolves"] as const)("sends no register request after leaving while the debounced lookup %s", async (settlement) => {
    const { direct, debounced, unmount } = await prepareCompetingLookups();
    await submitAgain();
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists.mock.calls.filter(([email]) => email === "race@example.com")).toHaveLength(2);
    await act(async () => { direct.resolve({ exists: false }); });
    expect(authApi.register).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => {
      if (settlement === "rejects") debounced.reject(new Error("timeout"));
      else debounced.resolve({ exists: false });
    });
    expect(authApi.register).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("sends no register request after leaving during the direct lookup", async () => {
    const { direct, unmount } = await prepareCompetingLookups();
    await submitAgain();
    expect(mockCheckEmailExists.mock.calls.filter(([email]) => email === "race@example.com")).toHaveLength(1);
    expect(authApi.register).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => { direct.resolve({ exists: false }); });
    expect(authApi.register).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("does not navigate after leaving while the register request is in flight", async () => {
    const { direct, unmount } = await prepareCompetingLookups();
    const registration = deferred<Awaited<ReturnType<typeof authApi.register>>>();
    jest.mocked(authApi.register).mockImplementationOnce(() => registration.promise);
    await submitAgain();
    await act(async () => { direct.resolve({ exists: false }); });
    expect(authApi.register).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => {
      registration.reject(new AxiosError("failure", undefined, undefined, undefined, { status: 403, data: { code: "PENDING_APPROVAL" } } as never));
    });
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("registers a new email and shows success under StrictMode", async () => {
    await fillRegister(false, true);
    expect(authApi.register).toHaveBeenCalledTimes(1);
    expect(screen.getByText("회원가입 완료!")).toBeInTheDocument();
  });

  it("keeps another address's existing-email note after a stale rejection", async () => {
    const lookupA = deferred<{ exists: boolean }>();
    const lookupB = deferred<{ exists: boolean }>();
    mockCheckEmailExists
      .mockImplementationOnce(() => lookupA.promise)
      .mockImplementationOnce(() => lookupB.promise);
    renderRegister();
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "first@example.com" } });
    await act(async () => { jest.advanceTimersByTime(250); });
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "second@example.com" } });
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists.mock.calls).toEqual([["first@example.com"], ["second@example.com"]]);
    await act(async () => { lookupB.resolve({ exists: true }); });
    expect(screen.getByRole("note")).toHaveTextContent(existingNote);
    await act(async () => { lookupA.reject(new Error("late")); });
    expect(screen.getByRole("note")).toHaveTextContent(existingNote);
  });

  it("keeps another address's checking state after a stale settlement", async () => {
    const lookupA = deferred<{ exists: boolean }>();
    const lookupB = deferred<{ exists: boolean }>();
    mockCheckEmailExists
      .mockImplementationOnce(() => lookupA.promise)
      .mockImplementationOnce(() => lookupB.promise);
    renderRegister();
    fireEvent.change(screen.getByLabelText("이름"), { target: { value: "홍길동" } });
    fireEvent.change(screen.getByLabelText("비밀번호", { selector: "input" }), { target: { value: "Passw0rd!x" } });
    fireEvent.change(screen.getByLabelText("비밀번호 확인"), { target: { value: "Passw0rd!x" } });
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "first@example.com" } });
    await act(async () => { jest.advanceTimersByTime(250); });
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "second@example.com" } });
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists.mock.calls).toEqual([["first@example.com"], ["second@example.com"]]);
    expect(screen.getByRole("button", { name: "다음" })).toBeDisabled();
    await act(async () => { lookupA.resolve({ exists: false }); });
    expect(screen.getByRole("button", { name: "다음" })).toBeDisabled();
    await act(async () => { lookupB.resolve({ exists: false }); });
    expect(screen.getByRole("button", { name: "다음" })).toBeEnabled();
  });

  it("waits for an earlier outstanding lookup before sending register", async () => {
    const { direct, debounced } = await prepareCompetingLookups();
    const registration = deferred<Awaited<ReturnType<typeof authApi.register>>>();
    jest.mocked(authApi.register).mockImplementationOnce(() => registration.promise);
    await submitAgain();
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists.mock.calls.filter(([email]) => email === "race@example.com")).toHaveLength(2);
    await act(async () => { direct.resolve({ exists: false }); });
    expect(authApi.register).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("회원가입 완료!")).not.toBeInTheDocument();
    await act(async () => { debounced.resolve({ exists: false }); });
    expect(authApi.register).toHaveBeenCalledTimes(2);
    expect(authApi.register).toHaveBeenLastCalledWith(expect.objectContaining({ email: "race@example.com" }));
    await act(async () => { registration.resolve({ success: true }); });
    expect(screen.getByText("회원가입 완료!")).toBeInTheDocument();
    expect(screen.queryByText(duplicateError)).not.toBeInTheDocument();
  });

  it("does not wait for a cancelled lookup for the submitted address", async () => {
    const cancelled = deferred<{ exists: boolean }>();
    const direct = deferred<{ exists: boolean }>();
    mockCheckEmailExists
      .mockImplementationOnce(() => cancelled.promise)
      .mockImplementationOnce(() => direct.promise);
    renderRegister();
    fireEvent.change(screen.getByLabelText("이름"), { target: { value: "홍길동" } });
    fireEvent.change(screen.getByLabelText("비밀번호", { selector: "input" }), { target: { value: "Passw0rd!x" } });
    fireEvent.change(screen.getByLabelText("비밀번호 확인"), { target: { value: "Passw0rd!x" } });
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "race@example.com" } });
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "other@example.com" } });
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "race@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.change(screen.getByLabelText("전화번호"), { target: { value: "010-1234-5678" } });
    fireEvent.change(screen.getByLabelText("생년월일"), { target: { value: "1990-01-01" } });
    await submitAgain();
    expect(mockCheckEmailExists.mock.calls).toEqual([["race@example.com"], ["race@example.com"]]);
    await act(async () => { direct.resolve({ exists: false }); });
    expect(authApi.register).toHaveBeenCalledTimes(1);
    expect(authApi.register).toHaveBeenCalledWith(expect.objectContaining({ email: "race@example.com" }));
    expect(screen.getByText("회원가입 완료!")).toBeInTheDocument();
    expect(screen.queryByText(duplicateError)).not.toBeInTheDocument();
  });

  it("does not release a newer lookup when a cancelled lookup settles", async () => {
    const cancelled = deferred<{ exists: boolean }>();
    const debounced = deferred<{ exists: boolean }>();
    const direct = deferred<{ exists: boolean }>();
    mockCheckEmailExists
      .mockImplementationOnce(() => cancelled.promise)
      .mockImplementationOnce(() => debounced.promise)
      .mockImplementationOnce(() => direct.promise);
    renderRegister();
    fireEvent.change(screen.getByLabelText("이름"), { target: { value: "홍길동" } });
    fireEvent.change(screen.getByLabelText("비밀번호", { selector: "input" }), { target: { value: "Passw0rd!x" } });
    fireEvent.change(screen.getByLabelText("비밀번호 확인"), { target: { value: "Passw0rd!x" } });
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "race@example.com" } });
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "other@example.com" } });
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "race@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.change(screen.getByLabelText("전화번호"), { target: { value: "010-1234-5678" } });
    fireEvent.change(screen.getByLabelText("생년월일"), { target: { value: "1990-01-01" } });
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists).toHaveBeenCalledTimes(2);
    await act(async () => { cancelled.resolve({ exists: false }); });
    await submitAgain();
    expect(mockCheckEmailExists.mock.calls).toEqual([["race@example.com"], ["race@example.com"], ["race@example.com"]]);
    await act(async () => { direct.resolve({ exists: false }); });
    expect(authApi.register).not.toHaveBeenCalled();
    await act(async () => { debounced.resolve({ exists: false }); });
    expect(authApi.register).toHaveBeenCalledTimes(1);
    expect(authApi.register).toHaveBeenCalledWith(expect.objectContaining({ email: "race@example.com" }));
    expect(screen.getByText("회원가입 완료!")).toBeInTheDocument();
    expect(screen.queryByText(duplicateError)).not.toBeInTheDocument();
  });

  it("keeps a recorded nonexisting result when a same-address lookup rejects", async () => {
    const { direct, debounced } = await prepareCompetingLookups();
    jest.mocked(authApi.register).mockResolvedValueOnce({ success: false });
    await submitAgain();
    await act(async () => { direct.resolve({ exists: false }); });
    expect(authApi.register).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert")).toHaveTextContent("회원가입에 실패했어요.");
    await act(async () => { jest.advanceTimersByTime(250); });
    await act(async () => { debounced.reject(new Error("lookup unavailable")); });
    await submitAgain();
    expect(mockCheckEmailExists.mock.calls.filter(([email]) => email === "race@example.com")).toHaveLength(2);
    expect(authApi.register).toHaveBeenCalledTimes(3);
    expect(authApi.register).toHaveBeenLastCalledWith(expect.objectContaining({ email: "race@example.com" }));
  });

  it("records nothing when a cancelled lookup resolves for the current address", async () => {
    const cancelled = deferred<{ exists: boolean }>();
    const current = deferred<{ exists: boolean }>();
    mockCheckEmailExists
      .mockImplementationOnce(() => cancelled.promise)
      .mockImplementationOnce(() => current.promise);
    renderRegister();
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "race@example.com" } });
    await act(async () => { jest.advanceTimersByTime(250); });
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "other@example.com" } });
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "race@example.com" } });
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists.mock.calls).toEqual([["race@example.com"], ["race@example.com"]]);
    await act(async () => { cancelled.resolve({ exists: true }); });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.queryByText(duplicateError)).not.toBeInTheDocument();
    expect(screen.getByLabelText("이메일")).not.toHaveAttribute("aria-invalid", "true");
    await act(async () => { current.resolve({ exists: false }); });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.queryByText(duplicateError)).not.toBeInTheDocument();
    expect(screen.getByLabelText("이메일")).not.toHaveAttribute("aria-invalid", "true");
  });

  it("keeps a direct duplicate result when the same-address debounced lookup rejects (order A)", async () => {
    const { direct, debounced } = await prepareCompetingLookups();
    await submitAgain();
    await act(async () => { direct.resolve({ exists: true }); });
    expectDuplicateAccountStep();
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists.mock.calls.filter(([email]) => email === "race@example.com")).toHaveLength(2);
    await act(async () => { debounced.reject(new Error("lookup unavailable")); });
    expectDuplicateAccountStep();
  });

  it("retains a direct duplicate through a later debounced false and resubmission", async () => {
    const { direct, debounced } = await prepareCompetingLookups();
    await submitAgain();
    await act(async () => { direct.resolve({ exists: true }); });
    expectDuplicateAccountStep();

    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists.mock.calls.filter(([email]) => email === "race@example.com")).toHaveLength(2);
    await act(async () => { debounced.resolve({ exists: false }); });
    expectDuplicateAccountStep();

    // Clear the field error without changing the lookup's normalized address.
    editAndAdvance("RACE@example.com");
    await submitAgain();
    expect(authApi.register).toHaveBeenCalledTimes(3);
    expect(authApi.register).toHaveBeenLastCalledWith(expect.objectContaining({ email: "race@example.com" }));
    expect(mockCheckEmailExists.mock.calls.filter(([email]) => email === "race@example.com")).toHaveLength(2);
    expectDuplicateAccountStep();

    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "race@example.com" } });
    expect(screen.getByRole("note")).toHaveTextContent(existingNote);
    expect(screen.getByLabelText("이메일")).not.toHaveAttribute("aria-invalid", "true");
  });

  it("uses a pre-register debounced duplicate after the direct lookup rejects (order B)", async () => {
    const { direct, debounced } = await prepareCompetingLookups();
    const registration = deferred<Awaited<ReturnType<typeof authApi.register>>>();
    jest.mocked(authApi.register).mockImplementationOnce(() => registration.promise);
    await submitAgain();
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(authApi.register).toHaveBeenCalledTimes(1);
    await act(async () => { direct.reject(new Error("lookup unavailable")); });
    expect(authApi.register).toHaveBeenCalledTimes(1);
    await act(async () => { debounced.resolve({ exists: true }); });
    expect(authApi.register).toHaveBeenCalledTimes(2);
    const lookupOrder = mockCheckEmailExists.mock.invocationCallOrder;
    expect(lookupOrder[lookupOrder.length - 1]).toBeLessThan(jest.mocked(authApi.register).mock.invocationCallOrder[1]);
    await act(async () => { registration.resolve({ success: true }); });
    expectDuplicateAccountStep();
  });

  it("allows success when the duplicate lookup was sent after register", async () => {
    const { direct, debounced } = await prepareCompetingLookups();
    const registration = deferred<Awaited<ReturnType<typeof authApi.register>>>();
    jest.mocked(authApi.register).mockImplementationOnce(() => registration.promise);
    await submitAgain();
    await act(async () => { direct.resolve({ exists: false }); });
    expect(authApi.register).toHaveBeenLastCalledWith(expect.objectContaining({ email: "race@example.com" }));
    await act(async () => { jest.advanceTimersByTime(250); });
    const lookupOrder = mockCheckEmailExists.mock.invocationCallOrder;
    expect(lookupOrder[lookupOrder.length - 1]).toBeGreaterThan(jest.mocked(authApi.register).mock.invocationCallOrder[1]);
    await act(async () => { debounced.resolve({ exists: true }); });
    await act(async () => { registration.resolve({ success: true }); });
    expect(screen.getByText("회원가입 완료!")).toBeInTheDocument();
    expect(screen.queryByText(duplicateError)).not.toBeInTheDocument();
  });

  it("retains a debounced duplicate when the direct lookup later reports false", async () => {
    const { direct, debounced } = await prepareCompetingLookups();
    await submitAgain();
    await act(async () => { jest.advanceTimersByTime(250); });
    await act(async () => { debounced.resolve({ exists: true }); });
    await act(async () => { direct.resolve({ exists: false }); });
    expectDuplicateAccountStep();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    // A case-only edit clears the field error without scheduling another lookup.
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "RACE@example.com" } });
    expect(screen.getByRole("note")).toHaveTextContent(existingNote);
    expect(screen.getByLabelText("이메일")).not.toHaveAttribute("aria-invalid", "true");
  });

  it("allows success when both same-address lookups reject", async () => {
    const { direct, debounced } = await prepareCompetingLookups();
    await submitAgain();
    await act(async () => { jest.advanceTimersByTime(250); });
    await act(async () => { debounced.reject(new Error("lookup unavailable")); });
    await act(async () => { direct.reject(new Error("lookup unavailable")); });
    expect(authApi.register).toHaveBeenLastCalledWith(expect.objectContaining({ email: "race@example.com" }));
    expect(screen.getByText("회원가입 완료!")).toBeInTheDocument();
    expect(screen.queryByText(duplicateError)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows no duplicate error or checked status when an unsettled debounced lookup rejects", async () => {
    mockCheckEmailExists.mockRejectedValue(new Error("lookup unavailable"));
    const { container } = renderRegister();
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "race@example.com" } });
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists).toHaveBeenCalledWith("race@example.com");
    expect(screen.queryByText(duplicateError)).not.toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(slotOf(container, "이메일")).toBeNull();
    expect(screen.getByLabelText("이메일")).not.toHaveAttribute("aria-invalid", "true");
  });

  it("uses the new address during the debounce window after an existing address", async () => {
    await returnToDuplicateEmail();
    editAndAdvance("new@example.com");
    expect(mockCheckEmailExists).not.toHaveBeenCalledWith("new@example.com");
    await submitAgain();
    expect(mockCheckEmailExists).toHaveBeenCalledWith("new@example.com");
    const lookupOrder = mockCheckEmailExists.mock.invocationCallOrder;
    const registerOrder = jest.mocked(authApi.register).mock.invocationCallOrder;
    expect(lookupOrder[lookupOrder.length - 1]).toBeLessThan(registerOrder[registerOrder.length - 1]);
    expect(authApi.register).toHaveBeenLastCalledWith(expect.objectContaining({ email: "new@example.com" }));
    expect(await screen.findByText("회원가입 완료!")).toBeInTheDocument();
    expect(screen.queryByText(duplicateError)).not.toBeInTheDocument();
  });

  it("checks the submitted address while its debounced lookup remains pending", async () => {
    await returnToDuplicateEmail();
    let resolveLookup!: (result: { exists: boolean }) => void;
    const pendingLookup = new Promise<{ exists: boolean }>((resolve) => { resolveLookup = resolve; });
    mockCheckEmailExists.mockImplementationOnce(() => pendingLookup).mockImplementation(answerByEmail);
    editAndAdvance("new@example.com");
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists.mock.calls.filter(([email]) => email === "new@example.com")).toHaveLength(1);
    await submitAgain();
    expect(mockCheckEmailExists.mock.calls.filter(([email]) => email === "new@example.com")).toHaveLength(2);
    expect(authApi.register).not.toHaveBeenCalledWith(expect.objectContaining({ email: "new@example.com" }));
    expect(screen.queryByText("회원가입 완료!")).not.toBeInTheDocument();
    await act(async () => { resolveLookup({ exists: false }); });
    expect(authApi.register).toHaveBeenLastCalledWith(expect.objectContaining({ email: "new@example.com" }));
    expect(await screen.findByText("회원가입 완료!")).toBeInTheDocument();
    expect(screen.queryByText(duplicateError)).not.toBeInTheDocument();
    expect(screen.getByText("회원가입 완료!")).toBeInTheDocument();
  });

  it("detects an existing address edited after a settled nonexisting address", async () => {
    // Keep the completed form available after the initial nonduplicate lookup.
    jest.mocked(authApi.register).mockResolvedValueOnce({ success: false });
    await fillRegister(false);
    expect(await screen.findByRole("alert")).toHaveTextContent("회원가입에 실패했어요.");
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    mockCheckEmailExists.mockImplementation(answerByEmail);
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "new@example.com" } });
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(mockCheckEmailExists).toHaveBeenLastCalledWith("new@example.com");
    editAndAdvance("EXISTING@example.com");
    await submitAgain();
    expect(mockCheckEmailExists).toHaveBeenLastCalledWith("existing@example.com");
    expect(authApi.register).toHaveBeenLastCalledWith(expect.objectContaining({ email: "existing@example.com" }));
    expect(await screen.findByText(duplicateError)).toBeInTheDocument();
    expect(screen.getByLabelText("이메일")).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText("회원가입 완료!")).not.toBeInTheDocument();
  });

  it("allows plain success when the direct lookup rejects", async () => {
    await returnToDuplicateEmail();
    mockCheckEmailExists.mockRejectedValueOnce(new Error("lookup unavailable"));
    editAndAdvance("new@example.com");
    await submitAgain();
    expect(mockCheckEmailExists).toHaveBeenLastCalledWith("new@example.com");
    expect(authApi.register).toHaveBeenLastCalledWith(expect.objectContaining({ email: "new@example.com" }));
    expect(await screen.findByText("회원가입 완료!")).toBeInTheDocument();
    expect(screen.queryByText(duplicateError)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("removes the existing-email note immediately when the address changes", async () => {
    mockCheckEmailExists.mockResolvedValue({ exists: true });
    renderRegister();
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "existing@example.com" } });
    expect(await screen.findByRole("note")).toHaveTextContent(existingNote);
    mockCheckEmailExists.mockImplementation(answerByEmail);
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "new@example.com" } });
    expect(mockCheckEmailExists).not.toHaveBeenCalledWith("new@example.com");
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.getByLabelText("이메일")).not.toHaveAttribute("aria-describedby", expect.stringContaining("register-email-note"));
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "another@example.com" } });
    mockCheckEmailExists.mockResolvedValue({ exists: true });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    await act(async () => { jest.advanceTimersByTime(250); });
    expect(screen.getByRole("note")).toHaveTextContent(existingNote);
  });
});

it("navigates a pending registration match to the login notice without errors", async () => {
  jest.clearAllMocks();
  jest.mocked(authApi.register).mockRejectedValue(new AxiosError("failure", undefined, undefined, undefined, { status: 403, data: { code: "PENDING_APPROVAL" } } as never));
  await fillRegister();
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/login?authError=LINK_PENDING_APPROVAL"));
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(document.querySelector('[data-slot="field-error-message"]')).toBeNull();
});

it.each([
  [403, "ACCESS_DENIED"],
  [400, "PENDING_APPROVAL"],
])("keeps the generic failure for HTTP %s with code %s", async (status, code) => {
  jest.clearAllMocks();
  jest.mocked(authApi.register).mockRejectedValue(new AxiosError("failure", undefined, undefined, undefined, { status, data: { code } } as never));
  await fillRegister();
  expect(await screen.findByRole("alert")).toHaveTextContent("네트워크 오류가 발생했어요. 다시 시도해 주세요.");
  expect(mockReplace).not.toHaveBeenCalled();
  expect(document.querySelector('[data-slot="field-error-message"]')).toBeNull();
});
