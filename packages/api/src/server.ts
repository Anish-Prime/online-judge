import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { and, asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, problems, submissions, testCases } from '../../shared/src/db';
import crypto from 'crypto';
import {
  SUBMISSION_QUEUE_NAME,
  SubmissionJobPayload,
  PlaygroundJobPayload,
  TERMINAL_STATUSES,
  PLAYGROUND_TERMINAL_STATUSES,
  getSubmissionChannel,
  getPlaygroundChannel,
  getPlaygroundResultKey,
  redisConnection,
} from '../../shared/src/queue';

const app = Fastify({ logger: true, trustProxy: true });
const rateLimitRedis = new Redis(redisConnection);

const submissionQueue = new Queue<SubmissionJobPayload | PlaygroundJobPayload>(SUBMISSION_QUEUE_NAME, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: 500,
    removeOnFail: 500,
  },
});

const playgroundRunSchema = z.object({
  language: z.enum(['cpp', 'python', 'javascript']),
  sourceCode: z.string().min(1).max(65_536),
  stdin: z.string().max(65_536).optional().default(''),
});

const createSubmissionSchema = z.object({
  problemSlug: z.string().min(1),
  language: z.enum(['cpp', 'python', 'javascript']),
  sourceCode: z.string().min(1).max(65_536),
});

const ALLOWED_ORIGINS = ['https://code.anishprime.in', 'http://localhost:5173'];

async function registerRoutes() {
  // 1. Register CORS first so every route gets CORS headers
  await app.register(cors, {
    origin: ALLOWED_ORIGINS, // Restrict to your deployed frontend domain in Milestone 5
  });

  // 2. Distributed Redis-backed rate limiter
  await app.register(rateLimit, {
    max: Number(process.env.RATE_LIMIT_MAX) || 100,
    timeWindow: '1 minute',
    redis: rateLimitRedis,
  });

  app.post(
    '/playground/run',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
        },
      },
    },
    async (request, reply) => {
      const parsed = playgroundRunSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }

      const runId = crypto.randomUUID();
      await submissionQueue.add('playground', {
        runId,
        ...parsed.data,
      });

      return reply.status(202).send({ runId, status: 'QUEUED' });
    }
  );

  app.get<{ Params: { id: string } }>(
    '/playground/:id/stream',
    async (request, reply) => {
      const { id } = request.params;
      const channel = getPlaygroundChannel(id);

      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });

      const sendEvent = (data: unknown) => {
        reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
      };

      const subClient = new Redis(redisConnection);
      let closed = false;

      const cleanup = async () => {
        if (closed) return;
        closed = true;
        await subClient.unsubscribe(channel).catch(() => {});
        await subClient.quit().catch(() => {});
        reply.raw.end();
      };

      await subClient.subscribe(channel);

      subClient.on('message', (_ch, message) => {
        if (closed) return;
        const parsed = JSON.parse(message);
        sendEvent(parsed);
        if (PLAYGROUND_TERMINAL_STATUSES.has(parsed.status)) {
          void cleanup();
        }
      });

      request.raw.on('close', () => {
        void cleanup();
      });

      // Check Redis cache in case the job already finished
      const cached = await rateLimitRedis.get(getPlaygroundResultKey(id));
      if (cached) {
        const parsed = JSON.parse(cached);
        sendEvent(parsed);
        if (PLAYGROUND_TERMINAL_STATUSES.has(parsed.status)) {
          await cleanup();
        }
      } else {
        sendEvent({ runId: id, status: 'QUEUED' });
      }

      return reply;
    }
  );

  app.get('/problems', async () => {
    return db.select().from(problems);
  });

  app.get<{ Params: { slug: string } }>('/problems/:slug', async (request, reply) => {
    const [problem] = await db
      .select()
      .from(problems)
      .where(eq(problems.slug, request.params.slug));

    if (!problem) {
      return reply.status(404).send({ error: 'Problem not found' });
    }

    const samples = await db
      .select()
      .from(testCases)
      .where(and(eq(testCases.problemId, problem.id), eq(testCases.isSample, true)))
      .orderBy(asc(testCases.orderIndex));

    const recentSubmissions = await db
      .select({
        id: submissions.id,
        language: submissions.language,
        status: submissions.status,
        runtimeMs: submissions.runtimeMs,
        passedTestCases: submissions.passedTestCases,
        totalTestCases: submissions.totalTestCases,
        createdAt: submissions.createdAt,
      })
      .from(submissions)
      .where(eq(submissions.problemId, problem.id))
      .orderBy(desc(submissions.createdAt))
      .limit(10);

    return { problem, samples, recentSubmissions };
  });

  app.post(
    '/submissions',
    {
      config: {
        rateLimit: {
          max: Number(process.env.RATE_LIMIT_MAX) || 10, // Strict cap on code execution submissions per IP
          timeWindow: '1 minute',
        },
      },
    },
    async (request, reply) => {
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

      const [submission] = await db
        .insert(submissions)
        .values({
          problemId: problem.id,
          language,
          sourceCode,
          status: 'QUEUED',
        })
        .returning();

      await submissionQueue.add('execute', { submissionId: submission.id });

      return reply.status(202).send({
        submissionId: submission.id,
        status: submission.status,
      });
    }
  );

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

  // Real-time SSE stream for submission status updates
  app.get<{ Params: { id: string } }>(
    '/submissions/:id/stream',
    async (request, reply) => {
      const { id } = request.params;
      const channel = getSubmissionChannel(id);

      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });

      const sendEvent = (data: unknown) => {
        reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
      };

      const subClient = new Redis(redisConnection);
      let closed = false;

      const cleanup = async () => {
        if (closed) return;
        closed = true;
        await subClient.unsubscribe(channel).catch(() => {});
        await subClient.quit().catch(() => {});
        reply.raw.end();
      };

      // 1. Subscribe FIRST to avoid missing events while querying DB
      await subClient.subscribe(channel);

      subClient.on('message', (_ch, message) => {
        if (closed) return;
        const parsed = JSON.parse(message);
        sendEvent(parsed);
        if (TERMINAL_STATUSES.has(parsed.status)) {
          void cleanup();
        }
      });

      request.raw.on('close', () => {
        void cleanup();
      });

      // 2. Check DB immediately to handle already-completed submissions
      const [current] = await db
        .select()
        .from(submissions)
        .where(eq(submissions.id, id));

      if (!current) {
        sendEvent({ error: 'Submission not found' });
        await cleanup();
        return reply;
      }

      sendEvent({
        submissionId: current.id,
        status: current.status,
        runtimeMs: current.runtimeMs,
        passedTestCases: current.passedTestCases,
        totalTestCases: current.totalTestCases,
        errorOutput: current.errorOutput,
        testCaseResults: current.testCaseResults,
      });

      if (TERMINAL_STATUSES.has(current.status)) {
        await cleanup();
      }

      return reply;
    }
  );
}

const start = async () => {
  await registerRoutes();
  const port = Number(process.env.PORT) || 3000;
  await app.listen({ port, host: '0.0.0.0' });
};

start().catch((err) => {
  app.log.error(err);
  process.exit(1);
});