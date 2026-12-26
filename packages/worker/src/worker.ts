import 'dotenv/config';
import { Worker, Job } from 'bullmq';
import Redis from 'ioredis';
import { asc, eq } from 'drizzle-orm';
import { db, problems, submissions, testCases } from '../../shared/src/db';
import {
  SUBMISSION_QUEUE_NAME,
  SubmissionJobPayload,
  SubmissionStatusEvent,
  PlaygroundJobPayload,
  PlaygroundResultEvent,
  getSubmissionChannel,
  getPlaygroundChannel,
  getPlaygroundResultKey,
  redisConnection,
} from '../../shared/src/queue';
import { LanguageFactory, SupportedLanguage } from './strategies/language.strategy';
import { runBatchInSandbox } from './sandbox/sandbox.runner';


const pubClient = new Redis(redisConnection);

async function publishStatus(event: SubmissionStatusEvent) {
  await pubClient.publish(
    getSubmissionChannel(event.submissionId),
    JSON.stringify(event)
  );
}

async function publishPlayground(event: PlaygroundResultEvent) {
  const payload = JSON.stringify(event);
  // Cache for 5 minutes so late SSE subscribers don't miss fast runs
  await pubClient.set(getPlaygroundResultKey(event.runId), payload, 'EX', 300);
  await pubClient.publish(getPlaygroundChannel(event.runId), payload);
}

async function processPlayground(job: Job<PlaygroundJobPayload>) {
  const { runId, language, sourceCode, stdin } = job.data;

  await publishPlayground({ runId, status: 'RUNNING' });

  const strategy = LanguageFactory.getStrategy(language);
  const result = await runBatchInSandbox({
    strategy,
    sourceCode,
    testCases: [{ input: stdin, expectedOutput: '' }],
    timeLimitMs: 3000,
    memoryLimitMb: 256,
  });

  // In playground mode, both AC and WA mean the program exited cleanly (0)
  const status =
    result.verdict === 'AC' || result.verdict === 'WA' ? 'OK' : result.verdict;

  await publishPlayground({
    runId,
    status,
    stdout: result.testCaseResults[0]?.actualOutput ?? '',
    stderr: result.errorOutput,
    runtimeMs: result.maxRuntimeMs,
  });

  console.log(`[Worker] Playground ${runId} -> ${status} (${result.maxRuntimeMs}ms)`);
}

async function processSubmission(job: Job<SubmissionJobPayload>) {
  const { submissionId } = job.data;

  const [submission] = await db
    .select()
    .from(submissions)
    .where(eq(submissions.id, submissionId));

  if (!submission) throw new Error(`Submission ${submissionId} not found`);

  const [problem] = await db
    .select()
    .from(problems)
    .where(eq(problems.id, submission.problemId));

  const cases = await db
    .select()
    .from(testCases)
    .where(eq(testCases.problemId, problem.id))
    .orderBy(asc(testCases.orderIndex));

  // 1. Transition to RUNNING & notify subscribers
  await db
    .update(submissions)
    .set({ status: 'RUNNING', totalTestCases: cases.length })
    .where(eq(submissions.id, submissionId));

  await publishStatus({
    submissionId,
    status: 'RUNNING',
    passedTestCases: 0,
    totalTestCases: cases.length,
  });

  const strategy = LanguageFactory.getStrategy(submission.language as SupportedLanguage);

  const result = await runBatchInSandbox({
    strategy,
    sourceCode: submission.sourceCode,
    testCases: cases.map((tc) => ({
      input: tc.input,
      expectedOutput: tc.expectedOutput,
    })),
    timeLimitMs: problem.timeLimitMs,
    memoryLimitMb: problem.memoryLimitMb,
  });

  // 2. Persist final verdict & notify subscribers
  await db
    .update(submissions)
    .set({
      status: result.verdict,
      runtimeMs: result.maxRuntimeMs,
      passedTestCases: result.passedTestCases,
      errorOutput: result.errorOutput,
      testCaseResults: result.testCaseResults,
      completedAt: new Date(),
    })
    .where(eq(submissions.id, submissionId));

  await publishStatus({
    submissionId,
    status: result.verdict,
    runtimeMs: result.maxRuntimeMs,
    passedTestCases: result.passedTestCases,
    totalTestCases: result.totalTestCases,
    errorOutput: result.errorOutput,
    testCaseResults: result.testCaseResults,
  });

  console.log(
    `[Worker] Submission ${submissionId} -> ${result.verdict} (${result.passedTestCases}/${result.totalTestCases}, max ${result.maxRuntimeMs}ms)`
  );
}

const worker = new Worker<SubmissionJobPayload | PlaygroundJobPayload>(
  SUBMISSION_QUEUE_NAME,
  async (job) => {
    if (job.name === 'playground') {
      return processPlayground(job as Job<PlaygroundJobPayload>);
    }
    return processSubmission(job as Job<SubmissionJobPayload>);
  },
  {
    connection: redisConnection,
    concurrency: 2,
  }
);

worker.on('failed', async (job, err) => {
  console.error(`[Worker] Job ${job?.id} failed:`, err.message);
  if (job?.name !== 'playground' && job?.data && 'submissionId' in job.data) {
    const submissionId = job.data.submissionId;
    await db
      .update(submissions)
      .set({ status: 'IE', errorOutput: 'Internal execution error', completedAt: new Date() })
      .where(eq(submissions.id, submissionId));

    await publishStatus({
      submissionId,
      status: 'IE',
      errorOutput: 'Internal execution error',
    });
  }
});

const shutdown = async () => {
  console.log('[Worker] Shutting down gracefully...');
  await worker.close();
  await pubClient.quit();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log('[Worker] Listening for submissions...');