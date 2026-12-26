export const SUBMISSION_QUEUE_NAME = 'code-submissions';

export interface SubmissionJobPayload {
  submissionId: string;
}

export interface TestCaseResult {
  index: number; // 1-based
  verdict: string;
  runtimeMs: number;
  input: string;
  expectedOutput: string;
  actualOutput: string;
  errorOutput?: string | null;
}

export interface SubmissionStatusEvent {
  submissionId: string;
  status: string;
  runtimeMs?: number | null;
  passedTestCases?: number;
  totalTestCases?: number;
  errorOutput?: string | null;
  testCaseResults?: TestCaseResult[] | null;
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

export interface PlaygroundJobPayload {
  runId: string;
  language: 'cpp' | 'python' | 'javascript';
  sourceCode: string;
  stdin: string;
}

export interface PlaygroundResultEvent {
  runId: string;
  status: 'QUEUED' | 'RUNNING' | 'OK' | 'CE' | 'TLE' | 'MLE' | 'RE' | 'IE';
  stdout?: string;
  stderr?: string | null;
  runtimeMs?: number;
}

export const PLAYGROUND_TERMINAL_STATUSES = new Set([
  'OK',
  'CE',
  'TLE',
  'MLE',
  'RE',
  'IE',
]);

export function getPlaygroundChannel(runId: string): string {
  return `playground:${runId}`;
}

export function getPlaygroundResultKey(runId: string): string {
  return `playground:result:${runId}`;
}