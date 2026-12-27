import { describe, expect, it } from 'vitest';
import type { TestReport, TestRunner } from '../../types/ipc';
import { findTests, mayHaveTests } from './findTests';
import { belongs, readReport } from './reports';

const find = (text: string, lang: string): string[] => findTests(text.split('\n'), lang).map((t) => `${t.line}${t.group ? '+' : ' '}${t.name}`);
const report = (runner: TestRunner, output: string, json: string | null = null): TestReport => ({ runner, output, report: json, command: '', cwd: '/p', code: 1 });

describe('finding tests', () => {
  it('in JavaScript', () => {
    expect(find("describe('a', () => {\n  it('b \\'c', () => {\n  });\n  describe(\"d\", () => {\n    test.only(`e`, async () => {})\n  });\n});\nit('f', () => {});\nit.each([1])('g %s', () => {});\nsubmit('x', 1);\nit(`h ${x}`, () => {});", 'typescript')).toEqual([
      '1+a', "2 a b 'c", '4+a d', '5 a d e', '8 f',
    ]);
  });
  it('in Python', () => {
    expect(find('def test_a():\n  pass\nclass TestB:\n    def test_c(self): ...\n    def helper(self): ...\nclass Other:\n    def test_no(self): ...\nasync def test_d(): ...', 'python')).toEqual(['1 test_a', '3+TestB', '4 TestB test_c', '8 test_d']);
  });
  it('in Rust and Go', () => {
    expect(find('mod x {\n}\n#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    #[ignore]\n    fn works() {}\n    #[tokio::test]\n    async fn too() {}\n    fn helper() {}\n}', 'rust')).toEqual(['4+tests', '8 tests::works', '10 tests::too']);
    expect(find('func TestA(t *testing.T) {\nfunc Testify(t *testing.T) {\nfunc BenchmarkB(b *testing.B) {', 'go')).toEqual(['1 TestA']);
  });
  it('only in test files', () => {
    expect(mayHaveTests('/a/b.test.tsx', 'tsx')).toBe(true);
    expect(mayHaveTests('/a/b.tsx', 'tsx')).toBe(false);
    expect(mayHaveTests('/a/test_b.py', 'python')).toBe(true);
    expect(mayHaveTests('/a/b.md', 'markdown')).toBe(false);
  });
});

describe('reading reports', () => {
  it('Vitest and Jest', () => {
    const json = JSON.stringify({
      testResults: [{ name: '/p/a.test.ts', assertionResults: [
        { ancestorTitles: ['x'], title: 'ok', status: 'passed', duration: 1.5 },
        { ancestorTitles: ['x'], title: 'bad', status: 'failed', duration: 2, failureMessages: ['\u001b[31mAssertionError\u001b[0m: no\n    at /p/lib.ts:3:1\n    at /p/a.test.ts:12:5'] },
      ] }],
    });
    expect(readReport(report('vitest', '', json), '/p/a.test.ts')).toMatchObject([{ name: 'x bad', status: 'failed', line: 12 }, { name: 'x ok', status: 'passed', ms: 1.5 }]);
    expect(readReport(report('jest', '', 'nonsense'), '/p/a')).toEqual([]);
  });
  it('Node', () => {
    const out = "TAP version 13\n# Subtest: g\n    # Subtest: ok one\n    ok 1 - ok one\n      ---\n      duration_ms: 0.5\n      ...\n    # Subtest: bad\n    not ok 2 - bad\n      ---\n      duration_ms: 1.2\n      type: 'test'\n      location: '/p/a.test.mjs:4:3'\n      failureType: 'testCodeFailure'\n      error: 'no good'\n      code: 'ERR_ASSERTION'\n      stack: |-\n        TestContext.<anonymous> (file:///p/a.test.mjs:5:12)\n      ...\n    1..2\nnot ok 1 - g\n  ---\n  duration_ms: 3\n  ...\n";
    expect(readReport(report('node', out), '/p/a.test.mjs')).toMatchObject([{ name: 'g bad', status: 'failed', line: 5, ms: 1.2 }, { name: 'g ok one', status: 'passed' }]);
  });
  it('pytest', () => {
    const out = 'tests/test_a.py::TestB::test_c PASSED   [ 50%]\ntests/test_a.py::TestB::test_d FAILED [100%]\n\n=== FAILURES ===\n____________ TestB.test_d ____________\ntests/test_a.py:9: in test_d\n    assert 1 == 2\nE   assert 1 == 2\n=== short test summary info ===\n';
    expect(readReport(report('pytest', out), '/p/tests/test_a.py')).toMatchObject([{ name: 'TestB test_d', status: 'failed', line: 9 }, { name: 'TestB test_c', status: 'passed' }]);
  });
  it('cargo and go', () => {
    const out = "test a::tests::works ... ok\ntest a::tests::bad ... FAILED\n\nfailures:\n\n---- a::tests::bad stdout ----\n\nthread 'a::tests::bad' (99) panicked at crates/x/src/a.rs:21:9:\nassertion failed\n\nfailures:\n    a::tests::bad\n";
    expect(readReport(report('cargo', out), '/w/crates/x/src/a.rs')).toMatchObject([{ status: 'failed', file: '/w/crates/x/src/a.rs', line: 21 }, { status: 'passed' }]);
    const g = ['{"Action":"output","Test":"TestA","Output":"    a_test.go:7: bad\\n"}', '{"Action":"fail","Test":"TestA","Elapsed":0.01}'].join('\n');
    expect(readReport(report('go', g), '/p/a_test.go')).toMatchObject([{ name: 'TestA', status: 'failed', file: '/p/a_test.go', line: 7, message: 'a_test.go:7: bad' }]);
  });
  it('matches results to marks', () => {
    expect(belongs('a::tests::works', { name: 'tests::works', group: false })).toBe(true);
    expect(belongs('a::tests::works', { name: 'tests', group: true })).toBe(true);
    expect(belongs('x bad too', { name: 'x bad', group: false })).toBe(false);
    expect(belongs('test_a[1-2]', { name: 'test_a', group: false })).toBe(true);
  });
});
