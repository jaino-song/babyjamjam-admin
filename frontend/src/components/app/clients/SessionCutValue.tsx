interface SessionCutValueProps {
    original: string;
    current: string;
    stacked?: boolean;
    "data-component": string;
}

export function SessionCutValue({ original, current, stacked, "data-component": base }: SessionCutValueProps) {
    return (
        <span data-component={base} data-slot="session-cut-value" data-source-component="SessionCutValue"
            className={stacked ? "flex flex-col items-end" : "whitespace-nowrap"}>
            <span data-component={`${base}_original`} data-slot="original" className="text-v3-text-muted line-through">
                <span className="sr-only">변경 전 </span>{original}
            </span>
            {!stacked && <span aria-hidden="true"> → </span>}
            <span data-component={`${base}_current`} data-slot="current">
                <span className="sr-only">변경 후 </span>{current}
            </span>
        </span>
    );
}
