export const SUBMISSION_QUEUE_NAME = 'code-submissions';

export interface SubmissionJobPayload {
  submissionId: string;
}

export interface SubmissionStatusEvent {
  submissionId: string;
  status: string;
  runtimeMs?: number | null;
  passedTestCases?: number;
  totalTestCases?: number;
  errorOutput?: string | null;
}

export const TERMINAL_STATUSES = new Set([
  'AC',
  'WA',
  'TLE',
  'MLE',
  'CE',
  'RE',
  'IE',
]);

export function getSubmissionChannel(submissionId: string): string {
  return `submission:${submissionId}`;
}

export const redisConnection = {
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: null,
};