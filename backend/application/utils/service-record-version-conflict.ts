import { ConflictException } from "@nestjs/common";
import { problemBody } from "./problem-bodies";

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
