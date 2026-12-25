import 'dotenv/config';
import Fastify from 'fastify';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, problems, submissions } from '../../shared/src/db';
import {
  SUBMISSION_QUEUE_NAME,
  SubmissionJobPayload,
  redisConnection,
} from '../../shared/src/queue';

const app = Fastify({ logger: true });

const submissionQueue = new Queue<SubmissionJobPayload>(SUBMISSION_QUEUE_NAME, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: 500, // Keep Redis memory bounded
    removeOnFail: 500,
  },
});

const createSubmissionSchema = z.object({
  problemSlug: z.string().min(1),
  language: z.enum(['cpp', 'python', 'javascript']),
  sourceCode: z.string().min(1).max(65_536), // Cap source code at 64 KB
});

app.get('/problems', async () => {
  return db.select().from(problems);
});

app.post('/submissions', async (request, reply) => {
  const parsed = createSubmissionSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.status(400).send({ error: parsed.error.flatten() });
  }

  const { problemSlug, language, sourceCode } = parsed.data;

  const [problem] = await db
    .select()
    .from(problems)
    .where(eq(problems.slug, problemSlug));

  if (!problem) {
    return reply.status(404).send({ error: 'Problem not found' });
  }

  // 1. Persist submission as QUEUED
  const [submission] = await db
    .insert(submissions)
    .values({
      problemId: problem.id,
      language,
      sourceCode,
      status: 'QUEUED',
    })
    .returning();

  // 2. Enqueue job asynchronously
  await submissionQueue.add('execute', { submissionId: submission.id });

  return reply.status(202).send({
    submissionId: submission.id,
    status: submission.status,
  });
});

app.get<{ Params: { id: string } }>('/submissions/:id', async (request, reply) => {
  const [submission] = await db
    .select()
    .from(submissions)
    .where(eq(submissions.id, request.params.id));

  if (!submission) {
    return reply.status(404).send({ error: 'Submission not found' });
  }

  return submission;
});

const start = async () => {
  const port = Number(process.env.PORT) || 3000;
  await app.listen({ port, host: '0.0.0.0' });
};

start().catch((err) => {
  app.log.error(err);
  process.exit(1);
});