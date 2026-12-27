/** The real runners' output, read by the page: Vitest, Node and cargo as the backend starts them. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import type { TestRunner } from '../../types/ipc';
import { readReport } from './reports';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dl-tests-')));
const env = { ...process.env, NO_COLOR: '1', CI: '1' } as Record<string, string>;
for (const k of Object.keys(env)) if (k.startsWith('VITEST') || k === 'FORCE_COLOR' || k === 'NODE_OPTIONS') delete env[k];
const run = (runner: TestRunner, cmd: string, args: string[], file: string, report?: string) => {
  const r = spawnSync(cmd, args, { cwd: dir, env, encoding: 'utf8' });
  return readReport({ runner, command: '', cwd: dir, code: r.status, report: report ? readFileSync(report, 'utf8') : null, output: r.stdout + r.stderr }, file).map((t) => `${t.status} ${t.name} ${t.line ?? ''}`.trim());
};

it('Vitest', () => {
  const file = join(dir, 'a.test.ts');
  writeFileSync(file, "describe('g', () => {\n  it('ok', () => {});\n  it('bad', () => {\n    expect(1).toBe(2);\n  });\n  it.skip('no', () => {});\n});\n");
  const out = join(dir, 'r.json');
  const args = [resolve('node_modules/vitest/vitest.mjs'), 'run', file, '--root', dir, '--globals', '--reporter=json', '--reporter=default', `--outputFile.json=${out}`];
  expect(run('vitest', 'node', args, file, out)).toEqual(['failed g bad 4', 'passed g ok', 'skipped g no']);
}, 60_000);

it('Node', () => {
  const file = join(dir, 'b.test.mjs');
  writeFileSync(file, "import { describe, it, test } from 'node:test';\nimport assert from 'node:assert';\ndescribe('g', () => {\n  it('ok', () => {});\n  it('bad', () => {\n    assert.equal(1, 2);\n  });\n});\ntest('top', () => {});\n");
  expect(run('node', 'node', ['--test', '--test-reporter=tap', file], file)).toEqual(['failed g bad 6', 'passed g ok', 'passed top']);
  expect(run('node', 'node', ['--test', '--test-reporter=tap', '--test-name-pattern=^g ok$', file], file)).toContain('passed g ok');
}, 60_000);

it.skipIf(spawnSync('cargo', ['-V']).status !== 0)('cargo', () => {
  mkdirSync(join(dir, 'src'));
  const file = join(dir, 'src/lib.rs');
  writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n');
  writeFileSync(file, '#[cfg(test)]\nmod tests {\n    #[test]\n    fn ok() {}\n    #[test]\n    fn bad() {\n        assert_eq!(1, 2);\n    }\n}\n');
  expect(run('cargo', 'cargo', ['test', '--offline'], file)).toEqual(['failed tests::bad 7', 'passed tests::ok']);
}, 60_000);
