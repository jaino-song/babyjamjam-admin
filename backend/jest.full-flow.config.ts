/** @jest-config-loader ts-node */
import type { Config } from "jest";

import unitConfig from "./jest.config";

const config: Config = {
    ...unitConfig,
    transform: {
        "^.+\\.(t|j)s$": ["ts-jest", { tsconfig: { isolatedModules: true } }],
    },
};

export default config;
