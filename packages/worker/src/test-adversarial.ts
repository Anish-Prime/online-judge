import { LanguageFactory, SupportedLanguage } from './strategies/language.strategy';
import { runInSandbox } from './sandbox/sandbox.runner';
import { evaluateVerdict, Verdict } from './evaluator/verdict.evaluator';

interface TestCase {
  name: string;
  language: SupportedLanguage;
  sourceCode: string;
  input: string;
  expectedOutput: string;
  expectedVerdict: Verdict;
  timeLimitMs?: number;
  memoryLimitMb?: number;
}

const TESTS: TestCase[] = [
  {
    name: '1. C++ Accepted (A + B)',
    language: 'cpp',
    sourceCode: `#include <iostream>
using namespace std;
int main() { long long a, b; cin >> a >> b; cout << a + b << "\\n"; }`,
    input: '15 27\n',
    expectedOutput: '42',
    expectedVerdict: 'AC',
  },
  {
    name: '2. Python Wrong Answer',
    language: 'python',
    sourceCode: `a, b = map(int, input().split())\nprint(a - b)`,
    input: '15 27\n',
    expectedOutput: '42',
    expectedVerdict: 'WA',
  },
  {
    name: '3. C++ Compilation Error',
    language: 'cpp',
    sourceCode: `int main() { undeclared_var = 10; }`,
    input: '',
    expectedOutput: '',
    expectedVerdict: 'CE',
  },
  {
    name: '4. Adversarial: Infinite Loop (TLE)',
    language: 'cpp',
    sourceCode: `int main() { while (true) {} }`,
    input: '',
    expectedOutput: '',
    expectedVerdict: 'TLE',
    timeLimitMs: 1500,
  },
  {
    name: '5. Adversarial: Memory Bomb (MLE)',
    language: 'python',
    // Allocate ~300 MB inside a 128 MB container
    sourceCode: `a = bytearray(300 * 1024 * 1024)\nprint(len(a))`,
    input: '',
    expectedOutput: '',
    expectedVerdict: 'MLE',
    memoryLimitMb: 128,
  },
  {
    name: '6. Adversarial: Fork Bomb (PidsLimit -> RE)',
    language: 'python',
    sourceCode: `import os\nwhile True:\n    os.fork()`,
    input: '',
    expectedOutput: '',
    expectedVerdict: 'RE',
    timeLimitMs: 2000,
  },
  {
    name: '7. Adversarial: Read-Only Filesystem Escape (RE)',
    language: 'python',
    sourceCode: `with open('/sandbox/hack.txt', 'w') as f:\n    f.write('pwned')`,
    input: '',
    expectedOutput: '',
    expectedVerdict: 'RE',
  },
  {
    name: '8. Adversarial: Stdout Flood (Capped + TLE)',
    language: 'python',
    sourceCode: `while True:\n    print("A" * 10000)`,
    input: '',
    expectedOutput: '',
    expectedVerdict: 'TLE',
    timeLimitMs: 1500,
  },
];

async function runSuite() {
  let passed = 0;

  for (const tc of TESTS) {
    const strategy = LanguageFactory.getStrategy(tc.language);
    const exec = await runInSandbox({
      strategy,
      sourceCode: tc.sourceCode,
      input: tc.input,
      timeLimitMs: tc.timeLimitMs ?? 3000,
      memoryLimitMb: tc.memoryLimitMb ?? 256,
    });

    const result = evaluateVerdict(exec, tc.expectedOutput);
    const ok = result.verdict === tc.expectedVerdict;
    if (ok) passed++;

    console.log(
      `${ok ? 'PASS' : 'FAIL'} | ${tc.name} -> got ${result.verdict} (expected ${tc.expectedVerdict}) [${result.runtimeMs}ms]`
    );
    if (!ok) {
      console.error('  Details:', {
        exitCode: exec.exitCode,
        oomKilled: exec.oomKilled,
        timedOut: exec.timedOut,
        stderr: exec.stderr.slice(0, 200),
      });
    }
  }

  console.log(`\nSummary: ${passed}/${TESTS.length} passed.`);
  if (passed !== TESTS.length) process.exit(1);
}

runSuite().catch((err) => {
  console.error(err);
  process.exit(1);
});