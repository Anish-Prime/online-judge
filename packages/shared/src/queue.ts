export const SUBMISSION_QUEUE_NAME = 'code-submissions';

export interface SubmissionJobPayload {
  submissionId: string;
}

export const redisConnection = {
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: null, // Required by BullMQ
};