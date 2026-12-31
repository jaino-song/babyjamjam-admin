import { matchesWhere } from "./prisma-where-evaluator";

describe("matchesWhere relation filters", () => {
    const list = { cases: [{ active: false }, { active: true }] };
    const row = { baby: { active: true } };
    const someActive = { cases: { some: { active: true } } };
    const noneActive = { cases: { none: { active: true } } };
    const isActive = { baby: { is: { active: true } } };
    const isNull = { baby: { is: null } };

    it("matches some when at least one related row matches", () => {
        expect(matchesWhere(list, someActive)).toBe(true);
        expect(matchesWhere({ cases: [{ active: false }] }, someActive)).toBe(false);
    });

    it.each([{}, { cases: undefined }, { cases: null }, { cases: [] }])(
        "treats %j as an empty list",
        (fixture) => {
            expect(matchesWhere(fixture, someActive)).toBe(false);
            expect(matchesWhere(fixture, noneActive)).toBe(true);
        },
    );

    it("matches none only when no related row matches", () => {
        expect(matchesWhere(list, noneActive)).toBe(false);
        expect(matchesWhere({ cases: [{ active: false }] }, noneActive)).toBe(true);
    });

    it("requires both some and none when they share a relation filter", () => {
        const where = { cases: { some: { active: true }, none: { active: false } } };
        expect(matchesWhere(list, where)).toBe(false);
        expect(matchesWhere({ cases: [{ active: true }] }, where)).toBe(true);
        expect(matchesWhere({ cases: [] }, where)).toBe(false);
    });

    it("evaluates AND against each individual related row", () => {
        const where = { cases: { some: { AND: [{ active: true }, { visits: { gte: 2 } }] } } };
        expect(matchesWhere({ cases: [{ active: true, visits: 2 }] }, where)).toBe(true);
        expect(matchesWhere({ cases: [{ active: true, visits: 1 }, { active: false, visits: 2 }] }, where)).toBe(false);
    });

    it("matches is only when the related row satisfies its predicate", () => {
        expect(matchesWhere(row, isActive)).toBe(true);
        expect(matchesWhere({ baby: { active: false } }, isActive)).toBe(false);
        expect(matchesWhere({ baby: null }, isActive)).toBe(false);
        expect(matchesWhere({}, isActive)).toBe(false);
    });

    it("matches is: null only for a missing or null related row", () => {
        expect(matchesWhere({ baby: null }, isNull)).toBe(true);
        expect(matchesWhere({}, isNull)).toBe(true);
        expect(matchesWhere(row, isNull)).toBe(false);
    });

    it("evaluates nested relations", () => {
        const where = { cases: { some: { baby: { is: { active: true } } } } };
        expect(matchesWhere({ cases: [row] }, where)).toBe(true);
        expect(matchesWhere({ cases: [{ baby: { active: false } }] }, where)).toBe(false);
    });

    it("throws for a non-list relation and for an array in a row relation", () => {
        expect(() => matchesWhere({ cases: {} }, someActive)).toThrow('prisma-where-evaluator: relation "cases" is not a list');
        expect(() => matchesWhere({ cases: {} }, noneActive)).toThrow('prisma-where-evaluator: relation "cases" is not a list');
        expect(() => matchesWhere({ baby: [] }, isActive)).toThrow('prisma-where-evaluator: relation "baby" is not a row');
    });

    it.each(["every", "isNot", "contains"])("still throws for the unsupported %s operator", (operator) => {
        expect(() => matchesWhere(list, { cases: { [operator]: {} } })).toThrow(`unsupported operator "${operator}"`);
    });

    it("uses the callback result when provided and falls back when undefined", () => {
        expect(matchesWhere({}, someActive, () => true)).toBe(true);
        expect(matchesWhere(list, someActive, () => false)).toBe(false);
        expect(matchesWhere(list, someActive, () => undefined)).toBe(true);
        expect(matchesWhere({ cases: [row] }, { cases: { some: isActive } }, (key) => key === "baby" ? false : undefined)).toBe(false);
    });

    it("still evaluates scalar operators", () => {
        expect(matchesWhere({ n: 1 }, { n: { gte: 1 } })).toBe(true);
        expect(matchesWhere({ n: 0 }, { n: { gte: 1 } })).toBe(false);
    });
});
