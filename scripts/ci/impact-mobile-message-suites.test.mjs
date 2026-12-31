import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { classifyPaths } from './impact.mjs';

const routePath = 'mobile/src/app/(shell)/messages/new';
const route = new URL(`../../${routePath}/`, import.meta.url);
const testDirectory = new URL('__tests__/', route);
const suites = [
  ['page.test.tsx', 123, 'submits new messages through the SMS channel'],
  ['page.recipient-drafts.test.tsx', 52, 'sends each of two recipients her own text, name and number'],
  ['page.service-start-price-year.test.tsx', 92, 'corrects the year and the amounts when the years arrive after the pick'],
  ['page.price-period-selection.test.tsx', 6, 'gives her complete stored quote back when the period goes 10, 15, 10'],
  ['page.price-period-held-quote-edits.test.tsx', 15, "stays empty through a branch template's 10, 15, 10"],
  ['page.price-period-held-quote-tables.test.tsx', 11, 'fills the untouched amounts from the table when the draft arrives at the price message'],
  ['page.price-template-edits.test.tsx', 82, 'takes the stale amounts off at once and refuses to send without them'],
  ['page.stale-price-quotes.test.tsx', 65, 'sends the quote that was captured when nothing changed'],
];
const helpers = ['page-test-support.tsx', 'page-test-fixtures.tsx'];

test('compose test entries preserve the original registration coverage', () => {
  for (const [filename, minimumCases, representativeCase] of suites) {
    const source = readFileSync(new URL(filename, testDirectory), 'utf8');
    assert.match(source, /^describe\("NewMessagePage", \(\) => \{/m, filename);
    assert.match(source, /^  installMessagePageDefaults\(\);/m, filename);
    assert.ok(source.includes(`it(${JSON.stringify(representativeCase)},`), filename);
    // Count authored registrations, including parameterized cases, without loading Jest or TSX.
    const registrations = [...source.matchAll(/^\s*(?:it|test)(?:\.each)?\(/gm)];
    assert.ok(registrations.length >= minimumCases, `${filename} has ${registrations.length} of ${minimumCases} registrations`);
    assert.doesNotMatch(source, /^\s*(?:(?:describe|it|test)\.(?:only|skip|todo)\b|[fx](?:describe|it|test)\()/m, filename);
  }

  const discoveredDirectory = readdirSync(testDirectory);
  for (const helper of helpers) {
    const source = readFileSync(new URL(helper, route), 'utf8');
    assert.doesNotMatch(source, /^\s*(?:describe|it|test)(?:\.each)?\(/m, helper);
    assert.ok(!discoveredDirectory.includes(helper), helper);
  }
});

test('each compose test entry and shared helper selects Mobile CI', () => {
  const paths = [
    ...suites.map(([filename]) => `${routePath}/__tests__/${filename}`),
    ...helpers.map(filename => `${routePath}/${filename}`),
  ];
  for (const path of paths) {
    assert.equal(classifyPaths([path]).selected.mobile, true, path);
  }
});
