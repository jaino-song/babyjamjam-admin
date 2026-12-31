import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
    return twMerge(clsx(inputs));
}

export { isSameOriginPath } from "./is-same-origin-path";

export * from "./service-record-link-selection";
export * from "./service-record-send-attempt";
