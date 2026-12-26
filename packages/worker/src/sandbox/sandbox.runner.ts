import Docker from 'dockerode';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { Writable } from 'stream';
import { LanguageStrategy } from '../strategies/language.strategy';
import { evaluateVerdict, Verdict } from '../evaluator/verdict.evaluator';
import type { TestCaseResult } from '../../../shared/src/queue';

const docker = new Docker({ socketPath: '/var/run/docker.sock' });

export interface ExecutionRequest {
  strategy: LanguageStrategy;
  sourceCode: string;
  input: string;
  timeLimitMs: number;
  memoryLimitMb: number;
}

export interface ExecutionResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  oomKilled: boolean;
  timedOut: boolean;
  compileError: boolean;
  runtimeMs: number;
}

export interface BatchTestCase {
  input: string;
  expectedOutput: string;
}

export interface BatchExecutionRequest {
  strategy: LanguageStrategy;
  sourceCode: string;
  testCases: BatchTestCase[];
  timeLimitMs: number;
  memoryLimitMb: number;
}

export interface BatchExecutionResult {
  verdict: Verdict;
  maxRuntimeMs: number;
  passedTestCases: number;
  totalTestCases: number;
  errorOutput: string | null;
  testCaseResults: TestCaseResult[];
}

const MAX_OUTPUT_BYTES = 1024 * 1024; // 1 MB cap per stream
const COMPILE_TIMEOUT_MS = 10_000;    // 10s cap to block C++ template bombs

const truncate = (s: string, max = 500) =>
  s.length > max ? s.slice(0, max) + '… (truncated)' : s;

/** Writable stream that collects up to `maxBytes` and silently drops the rest */
class CappedBufferStream extends Writable {
  private chunks: Buffer[] = [];
  private totalBytes = 0;

  constructor(private readonly maxBytes: number) {
    super();
  }

  _write(chunk: Buffer, _encoding: BufferEncoding, callback: () => void) {
    if (this.totalBytes < this.maxBytes) {
      const remaining = this.maxBytes - this.totalBytes;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      this.chunks.push(slice);
      this.totalBytes += slice.length;
    }
    callback();
  }

  toString(): string {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

async function execCommand(
  container: Docker.Container,
  cmd: string,
  timeoutMs: number
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  oomKilled: boolean;
  runtimeMs: number;
}> {
  const exec = await container.exec({
    Cmd: ['sh', '-c', cmd],
    AttachStdout: true,
    AttachStderr: true,
  });

  const stdoutStream = new CappedBufferStream(MAX_OUTPUT_BYTES);
  const stderrStream = new CappedBufferStream(MAX_OUTPUT_BYTES);

  const startTime = performance.now();
  const stream = await exec.start({ hijack: true, stdin: false });
  docker.modem.demuxStream(stream, stdoutStream, stderrStream);

  let timedOut = false;
  const timeoutHandle = setTimeout(async () => {
    timedOut = true;
    await container.kill().catch(() => {});
  }, timeoutMs);

  await new Promise<void>((resolve) => {
    stream.on('end', resolve);
    stream.on('close', resolve);
    stream.on('error', resolve);
  });

  clearTimeout(timeoutHandle);
  const runtimeMs = Math.round(performance.now() - startTime);

  const [execInspect, containerInspect] = await Promise.all([
    exec.inspect(),
    container.inspect().catch(() => null),
  ]);

  const exitCode = execInspect.ExitCode ?? 1;
  const oomKilled =
    Boolean(containerInspect?.State?.OOMKilled) || (!timedOut && exitCode === 137);

  return {
    exitCode,
    stdout: stdoutStream.toString(),
    stderr: stderrStream.toString(),
    timedOut,
    oomKilled,
    runtimeMs,
  };
}

export async function runBatchInSandbox(
  req: BatchExecutionRequest
): Promise<BatchExecutionResult> {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'judge-'));
  let container: Docker.Container | null = null;

  try {
    // 1. Write source code and all test case inputs to host temp directory
    await fs.chmod(workDir, 0o755);
    await fs.writeFile(
      path.join(workDir, req.strategy.sourceFileName),
      req.sourceCode,
      { mode: 0o644 }
    );

    await Promise.all(
      req.testCases.map((tc, idx) =>
        fs.writeFile(path.join(workDir, `input_${idx}.txt`), tc.input, { mode: 0o644 })
      )
    );

    const memoryBytes = req.memoryLimitMb * 1024 * 1024;

    // 2. Start ONE hardened ephemeral container kept alive by `sleep`
    container = await docker.createContainer({
      Image: req.strategy.image,
      Cmd: ['sleep', '300'],
      NetworkDisabled: true,
      WorkingDir: '/sandbox',
      HostConfig: {
        Binds: [`${workDir}:/sandbox:ro`],
        ReadonlyRootfs: true,
        Tmpfs: { '/tmp': 'rw,exec,nosuid,size=64m' },
        Memory: memoryBytes,
        MemorySwap: memoryBytes,
        NanoCpus: 500_000_000,
        PidsLimit: 64,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
      },
    });

    await container.start();

    // 3. Compile ONCE (if compiled language)
    const compileCmd = req.strategy.getCompileCommand();
    if (compileCmd) {
      const compileRes = await execCommand(container, compileCmd, COMPILE_TIMEOUT_MS);
      if (compileRes.timedOut || compileRes.exitCode !== 0) {
        return {
          verdict: 'CE',
          maxRuntimeMs: 0,
          passedTestCases: 0,
          totalTestCases: req.testCases.length,
          errorOutput: compileRes.timedOut
            ? 'Compilation timed out'
            : compileRes.stderr || 'Compilation failed',
          testCaseResults: [],
        };
      }
    }

    // 4. Execute all test cases and record Input / Actual / Expected for each
    let finalVerdict: Verdict = 'AC';
    let firstErrorOutput: string | null = null;
    let maxRuntimeMs = 0;
    let passedCount = 0;
    const testCaseResults: TestCaseResult[] = [];

    for (let i = 0; i < req.testCases.length; i++) {
      const runCmd = req.strategy.getRunCommand(`input_${i}.txt`);
      const res = await execCommand(container, runCmd, req.timeLimitMs);

      const evalResult = evaluateVerdict(
        { ...res, compileError: false },
        req.testCases[i].expectedOutput
      );

      maxRuntimeMs = Math.max(maxRuntimeMs, evalResult.runtimeMs);

      testCaseResults.push({
        index: i + 1,
        verdict: evalResult.verdict,
        runtimeMs: evalResult.runtimeMs,
        input: truncate(req.testCases[i].input),
        expectedOutput: truncate(req.testCases[i].expectedOutput),
        actualOutput: truncate(evalResult.actualOutput ?? res.stdout.trimEnd()),
        errorOutput: evalResult.errorOutput ?? null,
      });

      if (evalResult.verdict === 'AC') {
        passedCount++;
      } else {
        if (finalVerdict === 'AC') {
          finalVerdict = evalResult.verdict;
          firstErrorOutput = evalResult.errorOutput ?? null;
        }
        // TLE/MLE kills the container, so no further exec calls are possible
        if (evalResult.verdict === 'TLE' || evalResult.verdict === 'MLE') {
          break;
        }
      }
    }

    return {
      verdict: finalVerdict,
      maxRuntimeMs,
      passedTestCases: passedCount,
      totalTestCases: req.testCases.length,
      errorOutput: firstErrorOutput,
      testCaseResults,
    };
  } finally {
    if (container) {
      await container.remove({ force: true }).catch(() => {});
    }
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Single-test-case wrapper (keeps test-adversarial.ts working as-is) */
export async function runInSandbox(req: ExecutionRequest): Promise<ExecutionResult> {
  const batch = await runBatchInSandbox({
    strategy: req.strategy,
    sourceCode: req.sourceCode,
    testCases: [{ input: req.input, expectedOutput: '' }],
    timeLimitMs: req.timeLimitMs,
    memoryLimitMb: req.memoryLimitMb,
  });

  return {
    exitCode: batch.verdict === 'RE' ? 1 : 0,
    stdout: batch.testCaseResults[0]?.actualOutput ?? '',
    stderr: batch.errorOutput ?? '',
    oomKilled: batch.verdict === 'MLE',
    timedOut: batch.verdict === 'TLE',
    compileError: batch.verdict === 'CE',
    runtimeMs: batch.maxRuntimeMs,
  };
}