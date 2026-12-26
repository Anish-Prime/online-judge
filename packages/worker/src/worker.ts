import 'dotenv/config';
import { Worker, Job } from 'bullmq';
import Redis from 'ioredis';
import { asc, eq } from 'drizzle-orm';
import { db, problems, submissions, testCases } from '../../shared/src/db';
import {
  SUBMISSION_QUEUE_NAME,
  SubmissionJobPayload,
  SubmissionStatusEvent,
  getSubmissionChannel,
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

const worker = new Worker<SubmissionJobPayload>(
  SUBMISSION_QUEUE_NAME,
  processSubmission,
  {
    connection: redisConnection,
    concurrency: 2,
  }
);

worker.on('failed', async (job, err) => {
  console.error(`[Worker] Job ${job?.id} failed:`, err.message);
  if (job?.data.submissionId) {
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