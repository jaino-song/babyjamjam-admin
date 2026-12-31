import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const root = join(__dirname, "../..");
const helper = "application/services/service-record-cutoff.ts";
const finalization = "application/services/service-record-finalization.service.ts";
const snapshot = "application/usecases/eformsign-doc/create-and-send-service-record-snapshot.usecase.ts";
const edit = "infrastructure/database/repositories/service-record-edit.repository.ts";
const key = "service_record_in_house_cutoff_at";

const read = (file: string) => readFileSync(join(root, file), "utf8");
const section = (file: string, start: string, end: string) => {
    const source = read(file);
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeGreaterThan(from);
    return source.slice(from, to);
};

function productionFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const path = join(directory, entry.name);
        if (entry.isDirectory() && !["test", "tests", "__tests__", "fixtures", "dist", "node_modules"].includes(entry.name)) {
            return productionFiles(path);
        }
        return entry.isFile() && /\.(?:ts|[cm]?js|sql|sh)$/.test(entry.name) && !/\.(?:spec|test|fixture)\./.test(entry.name)
            ? [relative(root, path)]
            : [];
    });
}

function caseTimestampWrites(file: string, source: string): string[] {
    const violations: string[] = [];
    if (/\bINSERT\s+INTO\s+"?service_record_case"?(?![\w"])/i.test(source)
        || /\bUPDATE\s+"?service_record_case"?\s+[^`;]*?\bSET\b[^`;]*?"?created_at"?\s*=/i.test(source)) {
        violations.push(`${file} (SQL)`);
    }
    if (!file.endsWith(".ts") || !source.includes("service_record_case")) return violations;
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const aliases = new Set<string>();
    function findAliases(node: ts.Node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
            && node.initializer?.getText(tree).match(/\.service_record_case\b/)) {
            aliases.add(node.name.text);
        }
        ts.forEachChild(node, findAliases);
    }
    function findWrites(node: ts.Node) {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
            const { expression, name } = node.expression;
            const receiver = expression.getText(tree);
            if ((receiver.endsWith(".service_record_case") || aliases.has(receiver))
                && /^(?:create|createMany|update|updateMany|upsert)$/.test(name.text)) {
                const writesTimestamp = node.arguments.some(arg => /\bcreatedAt\b/.test(arg.getText(tree)));
                const unexpectedInsert = /^(?:create|createMany|upsert)$/.test(name.text)
                    && !(file === "application/services/service-record-lifecycle.service.ts"
                        && node.getText(tree) === "db.service_record_case.create({ data: { ...period, branchId, clientId, babyId, status } })");
                if (writesTimestamp || unexpectedInsert) violations.push(`${file} (${receiver}.${name.text})`);
            }
        }
        ts.forEachChild(node, findWrites);
    }
    findAliases(tree);
    findWrites(tree);
    return violations;
}

describe("service-record in-house cutoff source guard", () => {
    const sources = ["application", "domain", "infrastructure", "interface", "module", "scripts"]
        .flatMap(directory => productionFiles(join(root, directory)))
        .map(file => [file, read(file)] as const);

    it("filters candidate SQL before take and guards claims and freezes under the case lock", () => {
        const tick = section(finalization, "async processDueCases(", "let finalizedCount");
        expect(tick).toMatch(/readServiceRecordCutoff\(this\.prisma\)[\s\S]*findMany\(\{\s*where: \{[\s\S]*createdAt: \{ lt: cutoff \}[\s\S]*take: limit/);
        const claim = section(finalization, "private async claimFinalizationCase(", "private async readFinalizationCase(");
        expect(claim).toMatch(/\$transaction\([\s\S]*lockServiceRecordWriteSet\(tx,[\s\S]*lockServiceRecordCaseForWrite\(tx,[\s\S]*readServiceRecordCutoff\(tx\)[\s\S]*createdAt >= cutoff[\s\S]*freezeInitialFinalizationGeneration\(tx,[\s\S]*updateMany\(/);
    });

    it("starts executeCase with the direct-send cutoff check", () => {
        const execute = section(snapshot, "async executeCase(", "const tiers = this.getConfiguredTiers();");
        expect(execute).toMatch(/chunkCount: number }> \{\s*const cutoff = await readServiceRecordCutoff\(this\.prisma\);/);
        expect(execute).toMatch(/createdAt >= cutoff[\s\S]*throw codeOnlyProblemException\("SERVICE_RECORD_IN_HOUSE"\)/);
        expect(execute).not.toContain("$transaction");
    });

    it("reads the cutoff in the locked confirm transaction and gates only each target's record branch", () => {
        const confirm = section(edit, "private async confirmDraftWithClient(", "private async applyCasePlanDocuments(");
        expect(confirm).toMatch(/lockConfirmSourceTargets\(tx,[\s\S]*lockConfirmDraftTargets\([\s\S]*readServiceRecordCutoff\(tx\)[\s\S]*created_at[\s\S]*createdAt >= cutoff/);
        expect(confirm).toContain("isNewCase: isNewCase(target.source.caseId)");
        const docs = section(edit, "private async applyCasePlanDocuments(", "private async persistReevaluationIntents(");
        expect(docs).toMatch(/if \(!isNewCase && revision && plan\.documentJob && plan\.dispatchContext\)[\s\S]*operation: "record_snapshot"/);
    });

    it("uses only the uncached helper to read the key and has no production cutoff writer", () => {
        expect(sources.filter(([, source]) => source.includes(key)).map(([file]) => file)).toEqual([helper]);
        const source = read(helper);
        expect(source.match(/\bCUTOFF_KEY\b/g)).toHaveLength(2);
        expect(source).toMatch(/export async function readServiceRecordCutoff\([\s\S]*?\{\s*const setting = await tx\.system_setting\.findUnique\(\{ where: \{ key: CUTOFF_KEY \} }\)/);
        expect(sources.filter(([file, text]) => file !== helper && text.includes("readServiceRecordCutoff"))
            .map(([file]) => file).sort()).toEqual([finalization, snapshot, edit].sort());
    });

    it("keeps the production registration timestamp on its sole defaulted insert", () => {
        expect(sources.flatMap(([file, source]) => caseTimestampWrites(file, source))).toEqual([]);
        expect(read("application/services/service-record-lifecycle.service.ts")).toContain("db.service_record_case.create(");
    });
});
