import type { Config } from "jest";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

import agentConfig from "../jest.agent-e2e.config";
import authConfig from "../jest.auth-e2e.config";
import unitConfig from "../jest.config";

const backendRoot = join(__dirname, "..");
const transformPattern = "^.+\\.(t|j)s$";
const e2eTransform = {
    [transformPattern]: ["ts-jest", { tsconfig: { isolatedModules: true } }],
};
const stubConfigFile = "jest.full-flow.config.ts";
const dedicatedLanes = [
    { name: "auth-e2e", config: authConfig },
    { name: "agent-e2e", config: agentConfig },
];
const stubLanes = [
    {
        name: "full-flow",
        paths: [
            "test/e2e/full-flow.e2e.spec.ts",
            "test/e2e/service-record-link-safeguard.e2e.spec.ts",
            "test/e2e/sms-safeguard-tombstone.e2e.spec.ts",
        ],
        trailingArgs: [],
    },
    { name: "call-inbox", paths: ["test/e2e/call-inbox"], trailingArgs: [] },
    {
        name: "message-automation-cron",
        paths: ["test/e2e/message-automation-cron"],
        trailingArgs: ["--passWithNoTests", "...process.argv.slice(2)"],
    },
];

function readRunnerJestArguments(file: string) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    const invocations: string[][] = [];

    function visit(node: ts.Node) {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "run") {
            const [command, args] = node.arguments;
            if (command && ts.isStringLiteral(command) && command.text === "pnpm" && args && ts.isArrayLiteralExpression(args)) {
                const values = args.elements.map((arg) => ts.isStringLiteral(arg) ? arg.text : arg.getText(source));
                if (values[0] === "exec" && values[1] === "jest") {
                    invocations.push(values.slice(2));
                }
            }
        }
        ts.forEachChild(node, visit);
    }

    visit(source);
    return invocations;
}

describe("backend Jest E2E transforms", () => {
    it("retains the semantic transform for the default unit suite", () => {
        expect(unitConfig.transform).toStrictEqual({
            [transformPattern]: ["ts-jest", { tsconfig: "tsconfig.json" }],
        });
    });

    it.each(dedicatedLanes)("preserves the $name config with a per-file transform", ({ name, config }) => {
        expect(config).toStrictEqual({
            rootDir: "./",
            cacheDirectory: "<rootDir>/node_modules/.cache/jest",
            testEnvironment: "node",
            moduleFileExtensions: ["ts", "js", "json"],
            transform: e2eTransform,
            testMatch: [`<rootDir>/test/${name}/**/*.spec.ts`],
            moduleNameMapper: {
                "^nanoid$": "<rootDir>/test/auth-e2e/nanoid.stub.ts",
                "^application/(.*)$": "<rootDir>/application/$1",
                "^domain/(.*)$": "<rootDir>/domain/$1",
                "^infrastructure/(.*)$": "<rootDir>/infrastructure/$1",
                "^interface/(.*)$": "<rootDir>/interface/$1",
                "^module/(.*)$": "<rootDir>/module/$1",
            },
            maxWorkers: 1,
            testTimeout: 30_000,
        });
    });

    it("inherits the default config for the local-stub suites and overrides only the transform", () => {
        const { default: stubConfig } = jest.requireActual<{ default: Config }>(`../${stubConfigFile}`);
        expect(stubConfig).toStrictEqual({ ...unitConfig, transform: e2eTransform });
    });

    it.each(stubLanes)("uses the local-stub config in the $name runner's Jest invocation", ({ name, paths, trailingArgs }) => {
        const script = join(backendRoot, "scripts", `run-${name}-e2e.mjs`);
        expect(readRunnerJestArguments(script)).toStrictEqual([[
            "--config", stubConfigFile,
            ...paths,
            "--testPathIgnorePatterns=/node_modules/",
            "--runInBand",
            ...trailingArgs,
        ]]);
    });
});

describe("backend TypeScript roots cover E2E suites", () => {
    let typecheckRoots: Set<string>;

    beforeAll(() => {
        const configFile = join(backendRoot, "tsconfig.json");
        const { config, error } = ts.readConfigFile(configFile, ts.sys.readFile);
        expect(error).toBeUndefined();
        const parsedConfig = ts.parseJsonConfigFileContent(config, ts.sys, backendRoot, undefined, configFile);
        expect(parsedConfig.errors).toEqual([]);
        typecheckRoots = new Set(parsedConfig.fileNames);
    });

    it.each([
        ...dedicatedLanes.map(({ name }) => ({ name, paths: [`test/${name}/`] })),
        ...stubLanes,
    ])("includes every $name spec in the backend type check", ({ paths }) => {
        // Discover specs independently of the TypeScript roots, using the Jest path selectors.
        const pathPattern = new RegExp(paths.join("|"));
        const specs = ts.sys.readDirectory(join(backendRoot, "test"), [".ts"], undefined, ["**/*.spec.ts"])
            .filter((file) => pathPattern.test(relative(backendRoot, file).replaceAll("\\", "/")));

        expect(specs.length).toBeGreaterThan(0);
        expect(specs.filter((file) => !typecheckRoots.has(file))).toEqual([]);
    });
});
