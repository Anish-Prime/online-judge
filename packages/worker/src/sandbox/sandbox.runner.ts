import Docker from 'dockerode';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { LanguageStrategy } from '../strategies/language.strategy';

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

const MAX_OUTPUT_BYTES = 1024 * 1024; // Cap stdout/stderr at 1 MB to protect Node memory
const CE_SENTINEL = '__JUDGE_COMPILE_ERROR__';

export async function runInSandbox(req: ExecutionRequest): Promise<ExecutionResult> {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'judge-'));
  let container: Docker.Container | null = null;

  try {
    // 1. Write source code and input to host temp directory
    await fs.chmod(workDir, 0o755);
    await fs.writeFile(path.join(workDir, req.strategy.sourceFileName), req.sourceCode, { mode: 0o644 });
    await fs.writeFile(path.join(workDir, 'input.txt'), req.input, { mode: 0o644 });

    // 2. Build the shell command (compile if needed, emit sentinel on CE, then run)
    const compileCmd = req.strategy.getCompileCommand();
    const runCmd = req.strategy.getRunCommand('input.txt');
    const fullCmd = compileCmd
      ? `(${compileCmd}) || { echo "${CE_SENTINEL}" >&2; exit 1; } && ${runCmd}`
      : runCmd;

    const memoryBytes = req.memoryLimitMb * 1024 * 1024;

    // 3. Create hardened ephemeral container
    container = await docker.createContainer({
      Image: req.strategy.image,
      Cmd: ['sh', '-c', fullCmd],
      NetworkDisabled: true,
      WorkingDir: '/sandbox',
      HostConfig: {
        Binds: [`${workDir}:/sandbox:ro`], // Mount code & input READ-ONLY
        ReadonlyRootfs: true,
        Tmpfs: { '/tmp': 'rw,exec,nosuid,size=64m' },
        Memory: memoryBytes,
        MemorySwap: memoryBytes, // Disable swap so OOM triggers accurately
        NanoCpus: 500_000_000,   // 0.5 vCPU
        PidsLimit: 64,           // Defeat fork bombs
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
      },
    });

    const startTime = performance.now();
    await container.start();

    // 4. Enforce wall-clock timeout
    let timedOut = false;
    const timeoutHandle = setTimeout(async () => {
      timedOut = true;
      try {
        await container?.kill();
      } catch {
        // Container may have already exited
      }
    }, req.timeLimitMs);

    const waitResult = await container.wait();
    clearTimeout(timeoutHandle);
    const runtimeMs = Math.round(performance.now() - startTime);

    // 5. Inspect for OOMKilled and collect demultiplexed logs
    const inspectData = await container.inspect();
    const { stdout, stderr } = await collectLogs(container, MAX_OUTPUT_BYTES);

    // 6. Detect compilation error via sentinel and strip it from stderr
    const compileError = Boolean(compileCmd && stderr.includes(CE_SENTINEL));
    const cleanStderr = compileError ? stderr.replace(CE_SENTINEL, '').trim() : stderr;

    return {
      exitCode: waitResult.StatusCode,
      stdout,
      stderr: cleanStderr,
      oomKilled: Boolean(inspectData.State.OOMKilled),
      timedOut,
      compileError,
      runtimeMs,
    };
  } finally {
    // 7. Guaranteed cleanup of container and temp files
    if (container) {
      await container.remove({ force: true }).catch(() => {});
    }
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function collectLogs(
  container: Docker.Container,
  maxBytes: number
): Promise<{ stdout: string; stderr: string }> {
  const stream = await container.logs({ stdout: true, stderr: true, follow: false });
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let stdoutLen = 0;
  let stderrLen = 0;

  // Docker multiplexes stdout/stderr with an 8-byte header per frame
  const buf = Buffer.isBuffer(stream) ? stream : Buffer.from(stream as string);
  let offset = 0;
  while (offset + 8 <= buf.length) {
    const streamType = buf[offset]; // 1 = stdout, 2 = stderr
    const payloadSize = buf.readUInt32BE(offset + 4);
    const payload = buf.subarray(offset + 8, offset + 8 + payloadSize);
    offset += 8 + payloadSize;

    if (streamType === 1 && stdoutLen < maxBytes) {
      stdoutChunks.push(payload.subarray(0, maxBytes - stdoutLen));
      stdoutLen += payload.length;
    } else if (streamType === 2 && stderrLen < maxBytes) {
      stderrChunks.push(payload.subarray(0, maxBytes - stderrLen));
      stderrLen += payload.length;
    }
  }

  return {
    stdout: Buffer.concat(stdoutChunks).toString('utf8'),
    stderr: Buffer.concat(stderrChunks).toString('utf8'),
  };
}