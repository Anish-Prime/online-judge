import { ExecutionResult } from '../sandbox/sandbox.runner';

export type Verdict = 'AC' | 'WA' | 'TLE' | 'MLE' | 'CE' | 'RE';

export interface EvaluationResult {
  verdict: Verdict;
  runtimeMs: number;
  actualOutput?: string;
  errorOutput?: string;
}

/**
 * Standard CP output normalization:
 * - Normalize CRLF -> LF
 * - Strip trailing spaces on every line
 * - Strip trailing blank lines at EOF
 */
function normalizeOutput(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trimEnd();
}

export function evaluateVerdict(
  exec: ExecutionResult,
  expectedOutput: string
): EvaluationResult {
  // 1. Compilation Error
  if (exec.compileError) {
    return {
      verdict: 'CE',
      runtimeMs: exec.runtimeMs,
      errorOutput: exec.stderr,
    };
  }

  // 2. Memory Limit Exceeded (check before exitCode/RE since OOM sends SIGKILL 137)
  if (exec.oomKilled) {
    return {
      verdict: 'MLE',
      runtimeMs: exec.runtimeMs,
      errorOutput: 'Memory limit exceeded (OOMKilled by kernel)',
    };
  }

  // 3. Time Limit Exceeded
  if (exec.timedOut) {
    return {
      verdict: 'TLE',
      runtimeMs: exec.runtimeMs,
      errorOutput: 'Time limit exceeded',
    };
  }

  // 4. Runtime Error (non-zero exit, SIGSEGV 139, SIGFPE 136, uncaught exceptions)
  if (exec.exitCode !== 0) {
    return {
      verdict: 'RE',
      runtimeMs: exec.runtimeMs,
      errorOutput: exec.stderr || `Process exited with status ${exec.exitCode}`,
    };
  }

  // 5. Output comparison (AC vs WA)
  const actual = normalizeOutput(exec.stdout);
  const expected = normalizeOutput(expectedOutput);

  if (actual !== expected) {
    return {
      verdict: 'WA',
      runtimeMs: exec.runtimeMs,
      actualOutput: actual,
    };
  }

  return {
    verdict: 'AC',
    runtimeMs: exec.runtimeMs,
    actualOutput: actual,
  };
}