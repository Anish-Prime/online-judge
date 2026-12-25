import 'dotenv/config';
import { Worker, Job } from 'bullmq';
import { asc, eq } from 'drizzle-orm';
import { db, problems, submissions, testCases } from '../../shared/src/db';
import {
  SUBMISSION_QUEUE_NAME,
  SubmissionJobPayload,
  redisConnection,
} from '../../shared/src/queue';
import { LanguageFactory, SupportedLanguage } from './strategies/language.strategy';
import { runInSandbox } from './sandbox/sandbox.runner';
import { evaluateVerdict, Verdict } from './evaluator/verdict.evaluator';

async function processSubmission(job: Job<SubmissionJobPayload>) {
  const { submissionId } = job.data;

  const [submission] = await db
    .select()
    .from(submissions)
    .where(eq(submissions.id, submissionId));

  if (!submission) {
    throw new Error(`Submission ${submissionId} not found`);
  }

  const [problem] = await db
    .select()
    .from(problems)
    .where(eq(problems.id, submission.problemId));

  const cases = await db
    .select()
    .from(testCases)
    .where(eq(testCases.problemId, problem.id))
    .orderBy(asc(testCases.orderIndex));

  // Mark as RUNNING
  await db
    .update(submissions)
    .set({ status: 'RUNNING', totalTestCases: cases.length })
    .where(eq(submissions.id, submissionId));

  const strategy = LanguageFactory.getStrategy(submission.language as SupportedLanguage);

  let finalVerdict: Verdict = 'AC';
  let maxRuntimeMs = 0;
  let passedCount = 0;
  let errorOutput: string | null = null;

  for (const tc of cases) {
    const exec = await runInSandbox({
      strategy,
      sourceCode: submission.sourceCode,
      input: tc.input,
      timeLimitMs: problem.timeLimitMs,
      memoryLimitMb: problem.memoryLimitMb,
    });

    const evalResult = evaluateVerdict(exec, tc.expectedOutput);
    maxRuntimeMs = Math.max(maxRuntimeMs, evalResult.runtimeMs);

    if (evalResult.verdict !== 'AC') {
      finalVerdict = evalResult.verdict;
      errorOutput = evalResult.errorOutput ?? null;
      break; // Fail fast on first non-AC test case
    }
    passedCount++;
  }

  // Persist final verdict
  await db
    .update(submissions)
    .set({
      status: finalVerdict,
      runtimeMs: maxRuntimeMs,
      passedTestCases: passedCount,
      errorOutput,
      completedAt: new Date(),
    })
    .where(eq(submissions.id, submissionId));

  console.log(`[Worker] Submission ${submissionId} -> ${finalVerdict} (${passedCount}/${cases.length}, ${maxRuntimeMs}ms)`);
}

const worker = new Worker<SubmissionJobPayload>(
  SUBMISSION_QUEUE_NAME,
  processSubmission,
  {
    connection: redisConnection,
    concurrency: 2, // Limit concurrent Docker containers to protect host CPU/RAM
  }
);

worker.on('failed', async (job, err) => {
  console.error(`[Worker] Job ${job?.id} failed:`, err.message);
  if (job?.data.submissionId) {
    await db
      .update(submissions)
      .set({ status: 'IE', errorOutput: 'Internal execution error', completedAt: new Date() })
      .where(eq(submissions.id, job.data.submissionId));
  }
});

// Graceful shutdown: finish active containers before exiting
const shutdown = async () => {
  console.log('[Worker] Shutting down gracefully...');
  await worker.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log('[Worker] Listening for submissions...');