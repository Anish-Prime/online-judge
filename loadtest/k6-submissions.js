import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const enqueueDuration = new Trend('api_enqueue_ms');
const e2eVerdictDuration = new Trend('e2e_verdict_ms');
const acceptedCount = new Counter('verdicts_accepted');

const API_URL = __ENV.API_URL || 'http://localhost:3000';

export const options = {
  stages: [
    { duration: '10s', target: 5 },  // Warm-up: 5 concurrent users
    { duration: '20s', target: 15 }, // Peak load: 15 concurrent users
    { duration: '10s', target: 0 },  // Cool-down
  ],
  thresholds: {
    api_enqueue_ms: ['p(95)<200'],   // Fastify + Redis enqueue should stay < 200ms
    http_req_failed: ['rate<0.05'],  // < 5% HTTP errors
  },
};

const PAYLOADS = [
  {
    problemSlug: 'a-plus-b',
    language: 'cpp',
    sourceCode: '#include <iostream>\nusing namespace std;\nint main(){ long long a,b; cin>>a>>b; cout<<a+b<<"\\n"; }',
  },
  {
    problemSlug: 'a-plus-b',
    language: 'python',
    sourceCode: 'a, b = map(int, input().split())\nprint(a + b)',
  },
];

export default function () {
  const payload = PAYLOADS[__VU % PAYLOADS.length];
  const submitStart = Date.now();

  const res = http.post(`${API_URL}/submissions`, JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json' },
  });

  enqueueDuration.add(res.timings.duration);

  const ok = check(res, {
    'enqueued (202)': (r) => r.status === 202 || r.status === 201,
  });

  if (!ok) {
    sleep(1);
    return;
  }

  const submissionId = res.json('id') || res.json('submissionId');

  // Poll until terminal verdict (max 30s)
  for (let i = 0; i < 60; i++) {
    sleep(0.5);
    const poll = http.get(`${API_URL}/submissions/${submissionId}`);
    if (poll.status !== 200) continue;

    const status = poll.json('status') || poll.json('verdict');
    if (status && status !== 'PENDING' && status !== 'QUEUED' && status !== 'RUNNING') {
      e2eVerdictDuration.add(Date.now() - submitStart);
      if (status === 'ACCEPTED' || status === 'AC') {
        acceptedCount.add(1);
      }
      break;
    }
  }
}