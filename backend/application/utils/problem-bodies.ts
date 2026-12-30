import { ConflictException, HttpException } from "@nestjs/common";
import { PROBLEM_CATALOG } from "@babyjamjam/shared/errors/problem-details";

import type { ProblemCode, ProblemDetails, ProblemError } from "@babyjamjam/shared/errors/problem-details";

type CodeOnlyProblemFields = Pick<ProblemDetails, "code" | "params" | "outcome" | "recovery">;

function codeOnlyProblemFields(code: ProblemCode): CodeOnlyProblemFields {
    return {
        code,
        params: {},
        outcome: "NOT_APPLIED",
        recovery: { action: "NONE", retry: { mode: "NEVER" } },
    };
}

/**
 * Shape a field-level rejection as a public problem contract body.
 * The HTTP boundary replaces the texts with locale catalog copies, so the
 * codes and pointers here only have to identify the cause.
 *
 * `message` is an in-process compatibility alias for callers that read
 * `HttpException.message` (Nest derives it from a string `message` member);
 * the HTTP mapper copies only contract members, so it never reaches clients.
 */
export function problemBody(
    code: ProblemCode,
    error: ProblemError,
): Pick<ProblemDetails, "code" | "params" | "outcome" | "recovery" | "errors"> & { message: string } {
    return {
        code,
        params: {},
        outcome: "NOT_APPLIED",
        recovery: { action: "NONE", retry: { mode: "NEVER" } },
        errors: [error],
        message: error.detail,
    };
}

/** Attach a field problem to the HTTP status defined by its catalog code. */
export function fieldProblemException(code: ProblemCode, error: ProblemError): HttpException {
    return new HttpException(problemBody(code, error), PROBLEM_CATALOG[code].status);
}

/** `fieldProblemException` for a rejection that names several fields. */
export function fieldProblemsException(code: ProblemCode, errors: ProblemError[]): HttpException {
    return new HttpException({ ...problemBody(code, errors[0]!), errors }, PROBLEM_CATALOG[code].status);
}

/**
 * Shape an employee rejection that carries only its public code — no field
 * errors (resource-not-found, active-assignment conflict). Same contract
 * members as `problemBody` minus `errors`; `message` stays the in-process
 * compatibility alias and never reaches clients through the HTTP boundary.
 */
export function codeOnlyProblemBody(
    code: ProblemCode,
): CodeOnlyProblemFields & { message: string } {
    return {
        ...codeOnlyProblemFields(code),
        message: PROBLEM_CATALOG[code].detail["ko-KR"],
    };
}

/** The HTTP problem boundary localizes the response. Producers supply machine fields. */
export function codeOnlyProblemException(code: ProblemCode, extension?: { reason: string }): HttpException {
    return new HttpException({ ...codeOnlyProblemFields(code), ...extension }, PROBLEM_CATALOG[code].status);
}

/** Only these public concurrency hints may cross the missing-session conflict boundary. */
export class ServiceRecordVersionConflict extends ConflictException {
    constructor(pointer: "/insertionMarker" | "/rowVersion") {
        super(problemBody("REQUEST_CONFLICT", {
            pointer,
            code: "INVALID_VALUE",
            detail: pointer === "/insertionMarker"
                ? "회차 순서가 바뀌었어요. 새로고침한 뒤 회차와 날짜를 다시 확인해 주세요."
                : "회차 기록이 바뀌었어요. 새로고침한 뒤 기록을 다시 확인해 주세요.",
            location: "custom",
        }));
    }
}

export function isConflictException(error: unknown): error is ConflictException {
    return error instanceof ConflictException;
}

/**
 * Shape an unexpected mutation-boundary failure whose actual result is unknown.
 * The mapper stamps `UNKNOWN` + `CHECK_STATUS` for uncoded non-GET 5xx errors;
 * a code-carrying fallback must declare the same facts instead of defaulting
 * to `NOT_APPLIED`, or clients may treat a possibly-applied mutation as a
 * safe retry (EM-STATE-01).
 */
export function uncertainProblemBody(
    code: ProblemCode,
): Pick<ProblemDetails, "code" | "params" | "outcome" | "recovery"> & { message: string } {
    return {
        code,
        params: {},
        outcome: "UNKNOWN",
        recovery: { action: "CHECK_STATUS", retry: { mode: "NEVER" } },
        message: PROBLEM_CATALOG[code].detail["ko-KR"],
    };
}

/** A mutation whose actual result is unknown, at the HTTP status of its catalog code. */
export function uncertainProblemException(code: ProblemCode): HttpException {
    return new HttpException(uncertainProblemBody(code), PROBLEM_CATALOG[code].status);
}
