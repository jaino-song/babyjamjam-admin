import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";
import { ROLE_RADIUS, ROLE_SHADOW, ROLE_TEXT } from "../tokens/roles";

const mergeClasses = extendTailwindMerge({
    extend: {
        theme: {
            text: [...ROLE_TEXT],
            radius: [...ROLE_RADIUS],
            shadow: [...ROLE_SHADOW],
        },
    },
});

export function cn(...inputs: ClassValue[]) {
    return mergeClasses(clsx(inputs));
}

export { isSameOriginPath } from "./is-same-origin-path";

export * from "./service-record-link-selection";
