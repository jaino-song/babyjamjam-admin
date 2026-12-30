import { buildArgv, type Config } from "jest";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Script } from "node:vm";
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
const cronLane = {
    name: "message-automation-cron",
    paths: ["test/e2e/message-automation-cron"],
};
const stubLanes = [
    {
        name: "full-flow",
        paths: [
            "test/e2e/full-flow.e2e.spec.ts",
            "test/e2e/service-record-link-safeguard.e2e.spec.ts",
            "test/e2e/sms-safeguard-tombstone.e2e.spec.ts",
        ],
    },
    { name: "call-inbox", paths: ["test/e2e/call-inbox"] },
    cronLane,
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

    it.each(stubLanes.filter((lane) => lane !== cronLane))("uses the local-stub config in the $name runner's Jest invocation", ({ name, paths }) => {
        const script = join(backendRoot, "scripts", `run-${name}-e2e.mjs`);
        expect(readRunnerJestArguments(script)).toStrictEqual([[
            "--config", stubConfigFile,
            ...paths,
            "--testPathIgnorePatterns=/node_modules/",
            "--runInBand",
        ]]);
    });
});

describe("message automation cron E2E runner", () => {
    const runnerPath = join(backendRoot, "scripts", `run-${cronLane.name}-e2e.mjs`);
    const compiledRunner = ts.transpileModule(readFileSync(runnerPath, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const runner = new Script(`(async () => {\n${compiledRunner}\n})()`, { filename: runnerPath });
    const authConfigFile = "jest.auth-e2e.config.ts";
    const inlineConfig = '{"rootDir":"."}';

    it.each<{ name: string; args: string[]; config?: string }>([
        { name: "no arguments", args: [] },
        { name: "name filter", args: ["-t", "cron smoke"] },
        { name: "config-like option", args: ["--config-like=value"] },
        { name: "long flag", args: ["--config", authConfigFile, "-t", "cron smoke"], config: authConfigFile },
        { name: "long flag with equals", args: [`--config=${authConfigFile}`], config: authConfigFile },
        { name: "short flag", args: ["-c", authConfigFile], config: authConfigFile },
        { name: "short flag with equals", args: [`-c=${authConfigFile}`], config: authConfigFile },
        { name: "grouped short flags", args: ["-ic", authConfigFile], config: authConfigFile },
        { name: "grouped short flags with equals", args: [`-bic=${authConfigFile}`], config: authConfigFile },
        { name: "attached filename parsed as an empty config", args: [`-c${authConfigFile}`], config: "" },
        { name: "attached JSON", args: [`-c${inlineConfig}`], config: inlineConfig },
        { name: "config after the separator", args: ["--", "--config", authConfigFile] },
    ])("preserves Jest arguments and the database call order with $name", async ({ args, config }) => {
        const calls: string[][] = [];
        // Evaluate the actual runner with no host process or module loader. Every spawn is inert.
        await runner.runInNewContext({
            exports: {},
            process: { argv: ["node", runnerPath, ...args], env: {} },
            require(id: string) {
                switch (id) {
                    case "node:child_process":
                        return {
                            spawnSync(command: string, commandArgs: string[]) {
                                calls.push([command, ...commandArgs]);
                                return { status: 0 };
                            },
                        };
                    case "jest":
                        return { buildArgv };
                    default:
                        throw new Error(`Unexpected cron runner import: ${id}`);
                }
            },
        });

        const drop = ["dropdb", "--host", "localhost", "--username", "postgres", "--if-exists", "bjj_message_cron_e2e"];
        expect(calls).toStrictEqual([
            drop,
            ["createdb", "--host", "localhost", "--username", "postgres", "bjj_message_cron_e2e"],
            ["pnpm", "exec", "prisma", "migrate", "deploy"],
            ["pnpm", "run", "db:seed:e2e"],
            [
                "pnpm", "exec", "jest",
                ...(config === undefined ? ["--config", stubConfigFile] : []),
                ...cronLane.paths,
                "--testPathIgnorePatterns=/node_modules/", "--runInBand", "--passWithNoTests",
                ...args,
            ],
            drop,
        ]);
        const jestCall = calls[4];
        if (!jestCall) throw new Error("Missing cron Jest invocation");
        expect((await buildArgv(jestCall.slice(3))).config).toBe(config ?? stubConfigFile);
    });
});

describe("backend CI TypeScript roots cover E2E suites", () => {
    let typecheckRoots: Set<string>;

    beforeAll(() => {
        const configFile = join(backendRoot, "tsconfig.ci.json");
        const { config, error } = ts.readConfigFile(configFile, ts.sys.readFile);
        expect(error).toBeUndefined();
        const parsedConfig = ts.parseJsonConfigFileContent(config, ts.sys, backendRoot, undefined, configFile);
        expect(parsedConfig.errors).toEqual([]);
        typecheckRoots = new Set(parsedConfig.fileNames);
    });

    it.each([
        ...dedicatedLanes.map(({ name }) => ({ name, paths: [`test/${name}/`] })),
        ...stubLanes,
    ])("includes every $name spec in the CI type check", ({ paths }) => {
        // Discover specs independently of the TypeScript roots, using the Jest path selectors.
        const pathPattern = new RegExp(paths.join("|"));
        const specs = ts.sys.readDirectory(join(backendRoot, "test"), [".ts"], undefined, ["**/*.spec.ts"])
            .filter((file) => pathPattern.test(relative(backendRoot, file).replaceAll("\\", "/")));

        expect(specs.length).toBeGreaterThan(0);
        expect(specs.filter((file) => !typecheckRoots.has(file))).toEqual([]);
    });
});
