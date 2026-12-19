import { Alert, AlertDescription } from "@/components/ui/alert";
import type { ServiceRecordContext } from "@babyjamjam/service-record-ui";

interface ServiceRecordTerminationBannerProps {
    "data-component": string;
    termination: ServiceRecordContext["termination"];
}

export function ServiceRecordTerminationBanner({
    "data-component": dataComponent,
    termination,
}: ServiceRecordTerminationBannerProps) {
    if (!termination) return null;
    const [, month, day] = termination.day.split("-").map(Number);
    const copy = `서비스가 중단되었어요. 오늘 23:59까지 ${month}월 ${day}일까지의 기록만 제출할 수 있어요.`;

    return (
        <Alert
            variant="warning"
            className="mx-auto max-w-xl"
            data-component={dataComponent}
            data-source-component="ServiceRecordTerminationBanner"
            dataComponents={{ icon: `${dataComponent}_icon`, content: `${dataComponent}_content` }}
        >
            <AlertDescription wordBreak="keep">{copy}</AlertDescription>
        </Alert>
    );
}
