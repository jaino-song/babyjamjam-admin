import type { ReactNode } from "react";

/** Landing heading for the signed-out home route. */
export function HomeIntroTitle({ children }: { children: ReactNode }) {
    return <h1 className="mb-2 text-3xl font-bold text-foreground">{children}</h1>;
}

/** Landing subtitle for the signed-out home route. */
export function HomeIntroSubtitle({ children }: { children: ReactNode }) {
    return <p className="mb-4 text-lg text-muted-foreground">{children}</p>;
}
