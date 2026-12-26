import { useEffect, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import {
  Play,
  CheckCircle2,
  XCircle,
  Clock,
  Loader2,
  Terminal,
  Maximize2,
  Minimize2,
  Code2,
  BookOpen,
} from 'lucide-react';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000';

type Language = 'cpp' | 'python' | 'javascript';

interface Problem {
  id: string;
  slug: string;
  title: string;
  descriptionMd: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  timeLimitMs: number;
  memoryLimitMb: number;
}

interface SampleCase {
  id: string;
  input: string;
  expectedOutput: string;
}

interface SubmissionSummary {
  id: string;
  language: string;
  status: string;
  runtimeMs: number | null;
  passedTestCases: number;
  totalTestCases: number;
  createdAt: string;
}

interface TestCaseResult {
  index: number;
  verdict: string;
  runtimeMs: number;
  input: string;
  expectedOutput: string;
  actualOutput: string;
  errorOutput?: string | null;
}

interface LiveVerdict {
  submissionId: string;
  status: string;
  runtimeMs?: number | null;
  passedTestCases?: number;
  totalTestCases?: number;
  errorOutput?: string | null;
  testCaseResults?: TestCaseResult[] | null;
}

interface PlaygroundResult {
  status: string;
  stdout?: string;
  stderr?: string | null;
  runtimeMs?: number;
}

const STARTER_CODE: Record<Language, string> = {
  cpp: `#include <iostream>
using namespace std;

int main() {
    long long a, b;
    if (cin >> a >> b) {
        cout << a + b << "\\n";
    }
    return 0;
}
`,
  python: `import sys

data = sys.stdin.read().split()
if len(data) >= 2:
    print(int(data[0]) + int(data[1]))
`,
  javascript: `const fs = require('fs');
const [a, b] = fs.readFileSync(0, 'utf8').trim().split(/\\s+/).map(BigInt);
console.log((a + b).toString());
`,
};

const TERMINAL_STATUSES = new Set(['AC', 'WA', 'TLE', 'MLE', 'CE', 'RE', 'IE']);
const PLAYGROUND_TERMINAL_STATUSES = new Set(['OK', 'CE', 'TLE', 'MLE', 'RE', 'IE']);

function getStatusBadge(status: string) {
  switch (status) {
    case 'AC':
    case 'OK':
      return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
    case 'QUEUED':
    case 'RUNNING':
      return 'bg-amber-500/15 text-amber-400 border-amber-500/30';
    default:
      return 'bg-rose-500/15 text-rose-400 border-rose-500/30';
  }
}

export default function App() {
  const [mode, setMode] = useState<'problems' | 'playground'>('problems');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [customStdin, setCustomStdin] = useState('');
  const [playgroundResult, setPlaygroundResult] = useState<PlaygroundResult | null>(null);

  const [selectedCaseIdx, setSelectedCaseIdx] = useState(0);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string>('');
  const [activeProblem, setActiveProblem] = useState<Problem | null>(null);
  const [samples, setSamples] = useState<SampleCase[]>([]);
  const [recentSubmissions, setRecentSubmissions] = useState<SubmissionSummary[]>([]);

  const [language, setLanguage] = useState<Language>('cpp');
  const [code, setCode] = useState<string>(STARTER_CODE.cpp);
  const [submitting, setSubmitting] = useState(false);
  const [liveVerdict, setLiveVerdict] = useState<LiveVerdict | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);

  // Load problem list on mount
  useEffect(() => {
    fetch(`${API_BASE}/problems`)
      .then((res) => res.json())
      .then((data: Problem[]) => {
        setProblems(data);
        if (data.length > 0) setSelectedSlug(data[0].slug);
      })
      .catch(() => setErrorMsg('Failed to connect to API server.'));
  }, []);

  // Load selected problem details
  const loadProblemDetails = (slug: string) => {
    if (!slug) return;
    fetch(`${API_BASE}/problems/${slug}`)
      .then((res) => res.json())
      .then((data) => {
        setActiveProblem(data.problem);
        setSamples(data.samples || []);
        setRecentSubmissions(data.recentSubmissions || []);
      })
      .catch(() => setErrorMsg('Failed to load problem details.'));
  };

  useEffect(() => {
    loadProblemDetails(selectedSlug);
  }, [selectedSlug]);

  // Cleanup SSE on unmount
  useEffect(() => {
    return () => {
      eventSourceRef.current?.close();
    };
  }, []);

  const handleLanguageChange = (nextLang: Language) => {
    setLanguage(nextLang);
    setCode(STARTER_CODE[nextLang]);
  };

  const handleSubmit = async () => {
    if (!activeProblem) return;
    setErrorMsg(null);
    setSubmitting(true);
    setSelectedCaseIdx(0);
    setLiveVerdict({ submissionId: '', status: 'QUEUED' });
    eventSourceRef.current?.close();

    try {
      const res = await fetch(`${API_BASE}/submissions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          problemSlug: activeProblem.slug,
          language,
          sourceCode: code,
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || err.error || `HTTP ${res.status}`);
      }

      const { submissionId } = await res.json();
      setLiveVerdict({ submissionId, status: 'QUEUED' });

      const es = new EventSource(`${API_BASE}/submissions/${submissionId}/stream`);
      eventSourceRef.current = es;

      es.onmessage = (event) => {
        const payload: LiveVerdict = JSON.parse(event.data);
        setLiveVerdict(payload);

        if (TERMINAL_STATUSES.has(payload.status)) {
          es.close();
          setSubmitting(false);
          loadProblemDetails(activeProblem.slug);
        }
      };

      es.onerror = () => {
        es.close();
        setSubmitting(false);
      };
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Submission failed');
      setSubmitting(false);
      setLiveVerdict(null);
    }
  };

  const handlePlaygroundRun = async () => {
    setErrorMsg(null);
    setSubmitting(true);
    setPlaygroundResult({ status: 'QUEUED' });
    eventSourceRef.current?.close();

    try {
      const res = await fetch(`${API_BASE}/playground/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language,
          sourceCode: code,
          stdin: customStdin,
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || err.error || `HTTP ${res.status}`);
      }

      const { runId } = await res.json();
      const es = new EventSource(`${API_BASE}/playground/${runId}/stream`);
      eventSourceRef.current = es;

      es.onmessage = (event) => {
        const payload: PlaygroundResult = JSON.parse(event.data);
        setPlaygroundResult(payload);
        if (PLAYGROUND_TERMINAL_STATUSES.has(payload.status)) {
          es.close();
          setSubmitting(false);
        }
      };

      es.onerror = () => {
        es.close();
        setSubmitting(false);
      };
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Execution failed');
      setSubmitting(false);
      setPlaygroundResult(null);
    }
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col font-sans">
      {/* Top Navbar */}
      <header className="h-14 border-b border-zinc-800 px-6 flex items-center justify-between bg-zinc-900/60">
        <div className="flex items-center gap-3">
          <Terminal className="w-5 h-5 text-emerald-400" />
          <span className="font-semibold tracking-tight">Distributed Online Judge</span>
        </div>

        <div className="flex items-center gap-3">
          {/* Mode Switcher */}
          <div className="flex bg-zinc-900 border border-zinc-800 rounded-md p-0.5 text-xs">
            <button
              onClick={() => setMode('problems')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded transition cursor-pointer ${
                mode === 'problems'
                  ? 'bg-zinc-800 text-zinc-100 font-medium'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              Problems
            </button>
            <button
              onClick={() => setMode('playground')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded transition cursor-pointer ${
                mode === 'playground'
                  ? 'bg-zinc-800 text-zinc-100 font-medium'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              Playground
            </button>
          </div>

          {mode === 'problems' && (
            <select
              value={selectedSlug}
              onChange={(e) => setSelectedSlug(e.target.value)}
              className="bg-zinc-900 border border-zinc-700 rounded-md px-3 py-1.5 text-sm focus:outline-none focus:border-emerald-500"
            >
              {problems.map((p) => (
                <option key={p.id} value={p.slug}>
                  {p.title} ({p.difficulty})
                </option>
              ))}
            </select>
          )}
        </div>
      </header>

      {/* Main Split Pane */}
      <main className="flex-1 grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-zinc-800">
        {/* Left Pane: Playground I/O OR Problem Description */}
        <section className="p-6 overflow-y-auto space-y-6 max-h-[calc(100vh-3.5rem)]">
          {mode === 'playground' ? (
            <div className="space-y-4">
              <div>
                <h1 className="text-xl font-bold mb-1">Sandbox Playground</h1>
                <p className="text-xs text-zinc-400">
                  Run arbitrary code in an isolated Docker container (Limits: 3000 ms, 256 MB, no
                  network).
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-zinc-300 uppercase tracking-wider">
                  Standard Input (stdin)
                </label>
                <textarea
                  value={customStdin}
                  onChange={(e) => setCustomStdin(e.target.value)}
                  placeholder="Enter custom input here (optional)..."
                  rows={6}
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-lg p-3 text-xs font-mono text-zinc-200 focus:outline-none focus:border-emerald-500 resize-y"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-300 uppercase tracking-wider">
                    Output
                  </span>
                  {playgroundResult && (
                    <div className="flex items-center gap-3 text-xs">
                      <span
                        className={`px-2 py-0.5 rounded border font-semibold ${getStatusBadge(
                          playgroundResult.status
                        )}`}
                      >
                        {playgroundResult.status}
                      </span>
                      {playgroundResult.runtimeMs != null && (
                        <span className="text-zinc-400">{playgroundResult.runtimeMs} ms</span>
                      )}
                    </div>
                  )}
                </div>
                <pre className="min-h-[160px] max-h-[320px] overflow-auto bg-zinc-900 border border-zinc-800 rounded-lg p-3 text-xs font-mono text-zinc-200 whitespace-pre-wrap">
                  {playgroundResult?.stderr
                    ? playgroundResult.stderr
                    : playgroundResult?.stdout ||
                      (playgroundResult?.status === 'RUNNING' ||
                      playgroundResult?.status === 'QUEUED'
                        ? 'Executing in sandbox...'
                        : 'Run your code to see output here.')}
                </pre>
              </div>
            </div>
          ) : activeProblem ? (
            <>
              <div>
                <div className="flex items-center gap-3 mb-2">
                  <h1 className="text-2xl font-bold">{activeProblem.title}</h1>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                    {activeProblem.difficulty}
                  </span>
                </div>
                <div className="flex gap-4 text-xs text-zinc-400">
                  <span>Time Limit: {activeProblem.timeLimitMs} ms</span>
                  <span>Memory Limit: {activeProblem.memoryLimitMb} MB</span>
                </div>
              </div>

              <div className="text-zinc-300 leading-relaxed whitespace-pre-wrap text-sm">
                {activeProblem.descriptionMd}
              </div>

              {samples.length > 0 && (
                <div className="space-y-3">
                  <h2 className="text-sm font-semibold text-zinc-300 uppercase tracking-wider">
                    Sample Test Cases
                  </h2>
                  {samples.map((s, idx) => (
                    <div
                      key={s.id}
                      className="bg-zinc-900 border border-zinc-800 rounded-lg p-3 space-y-2 text-xs font-mono"
                    >
                      <div className="text-zinc-400 font-sans font-medium">Example {idx + 1}</div>
                      <div>
                        <span className="text-zinc-500">Input:</span>
                        <pre className="mt-1 bg-zinc-950 p-2 rounded text-zinc-200">{s.input}</pre>
                      </div>
                      <div>
                        <span className="text-zinc-500">Expected Output:</span>
                        <pre className="mt-1 bg-zinc-950 p-2 rounded text-zinc-200">
                          {s.expectedOutput}
                        </pre>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Recent Submissions */}
              <div className="space-y-2 pt-2">
                <h2 className="text-sm font-semibold text-zinc-300 uppercase tracking-wider">
                  Recent Submissions
                </h2>
                {recentSubmissions.length === 0 ? (
                  <p className="text-xs text-zinc-500">No submissions yet.</p>
                ) : (
                  <div className="border border-zinc-800 rounded-lg overflow-hidden">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-zinc-900 text-zinc-400">
                        <tr>
                          <th className="px-3 py-2">Verdict</th>
                          <th className="px-3 py-2">Lang</th>
                          <th className="px-3 py-2">Cases</th>
                          <th className="px-3 py-2">Runtime</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800">
                        {recentSubmissions.map((sub) => (
                          <tr key={sub.id} className="bg-zinc-950/60">
                            <td className="px-3 py-2">
                              <span
                                className={`px-2 py-0.5 rounded border font-semibold ${getStatusBadge(
                                  sub.status
                                )}`}
                              >
                                {sub.status}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-zinc-300">{sub.language}</td>
                            <td className="px-3 py-2 text-zinc-300">
                              {sub.passedTestCases}/{sub.totalTestCases}
                            </td>
                            <td className="px-3 py-2 text-zinc-400">
                              {sub.runtimeMs != null ? `${sub.runtimeMs} ms` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : (
            <p className="text-sm text-zinc-400">Loading problem...</p>
          )}
        </section>

        {/* Right Pane: Monaco Editor + Live Verdict */}
        <section
          className={
            isFullscreen
              ? 'fixed inset-0 z-50 bg-zinc-950 flex flex-col'
              : 'flex flex-col max-h-[calc(100vh-3.5rem)]'
          }
        >
          {/* Editor Toolbar */}
          <div className="h-12 border-b border-zinc-800 px-4 flex items-center justify-between bg-zinc-900/40">
            <select
              value={language}
              onChange={(e) => handleLanguageChange(e.target.value as Language)}
              className="bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1 text-xs focus:outline-none focus:border-emerald-500"
            >
              <option value="cpp">C++ 20 (g++)</option>
              <option value="python">Python 3.12</option>
              <option value="javascript">JavaScript (Node 22)</option>
            </select>

            <div className="flex items-center gap-2">
              <button
                onClick={() => setIsFullscreen((f) => !f)}
                title={isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
                className="p-1.5 rounded-md bg-zinc-900 border border-zinc-700 text-zinc-300 hover:text-white hover:border-zinc-500 transition cursor-pointer"
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
              </button>

              <button
                onClick={mode === 'playground' ? handlePlaygroundRun : handleSubmit}
                disabled={submitting || (mode === 'problems' && !activeProblem)}
                className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold px-4 py-1.5 rounded-md transition cursor-pointer"
              >
                {submitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                {submitting ? 'Running...' : mode === 'playground' ? 'Run Code' : 'Submit'}
              </button>
            </div>
          </div>

          {/* Monaco Code Editor */}
          <div className="flex-1 min-h-[360px]">
            <Editor
              height="100%"
              language={language === 'cpp' ? 'cpp' : language}
              theme="vs-dark"
              value={code}
              onChange={(val) => setCode(val ?? '')}
              options={{
                minimap: { enabled: false },
                fontSize: 14,
                scrollBeyondLastLine: false,
                automaticLayout: true,
              }}
            />
          </div>

          {/* Live Verdict Drawer (shown in Problems mode) */}
          {mode === 'problems' && (
            <div className="border-t border-zinc-800 bg-zinc-900/60 p-4 min-h-[120px] max-h-[40vh] overflow-y-auto">
              {errorMsg && (
                <div className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 p-3 rounded-md mb-2">
                  {errorMsg}
                </div>
              )}

              {liveVerdict ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      {liveVerdict.status === 'AC' ? (
                        <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                      ) : TERMINAL_STATUSES.has(liveVerdict.status) ? (
                        <XCircle className="w-5 h-5 text-rose-400" />
                      ) : (
                        <Loader2 className="w-5 h-5 text-amber-400 animate-spin" />
                      )}
                      <span
                        className={`text-sm font-bold px-2.5 py-0.5 rounded border ${getStatusBadge(
                          liveVerdict.status
                        )}`}
                      >
                        {liveVerdict.status}
                      </span>
                    </div>

                    <div className="flex items-center gap-4 text-xs text-zinc-400">
                      {liveVerdict.totalTestCases != null && (
                        <span>
                          Passed: {liveVerdict.passedTestCases ?? 0}/{liveVerdict.totalTestCases}
                        </span>
                      )}
                      {liveVerdict.runtimeMs != null && (
                        <span className="flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5" />
                          {liveVerdict.runtimeMs} ms
                        </span>
                      )}
                    </div>
                  </div>

                  {liveVerdict.errorOutput && (
                    <pre className="text-xs font-mono text-rose-300 bg-zinc-950 border border-zinc-800 p-3 rounded-md overflow-x-auto max-h-32">
                      {liveVerdict.errorOutput}
                    </pre>
                  )}

                  {liveVerdict.testCaseResults && liveVerdict.testCaseResults.length > 0 && (
                    <div className="mt-3 space-y-3">
                      {/* Case Selector Tabs */}
                      <div className="flex flex-wrap gap-2">
                        {liveVerdict.testCaseResults.map((tc, idx) => {
                          const isPassed = tc.verdict === 'AC';
                          const isSelected = idx === selectedCaseIdx;
                          return (
                            <button
                              key={tc.index}
                              onClick={() => setSelectedCaseIdx(idx)}
                              className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium border transition cursor-pointer ${
                                isSelected
                                  ? 'bg-zinc-800 border-zinc-600 text-zinc-100'
                                  : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  isPassed ? 'bg-emerald-400' : 'bg-rose-400'
                                }`}
                              />
                              Case {tc.index}
                            </button>
                          );
                        })}
                      </div>

                      {/* Selected Case I/O */}
                      {(() => {
                        const activeCase = liveVerdict.testCaseResults[selectedCaseIdx];
                        if (!activeCase) return null;
                        return (
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs font-mono">
                            <div className="bg-zinc-950 border border-zinc-800 rounded p-2">
                              <div className="text-zinc-500 font-sans mb-1">Input</div>
                              <pre className="text-zinc-200 whitespace-pre-wrap">
                                {activeCase.input || '(empty)'}
                              </pre>
                            </div>
                            <div
                              className={`bg-zinc-950 border rounded p-2 ${
                                activeCase.verdict === 'AC'
                                  ? 'border-emerald-500/30'
                                  : 'border-rose-500/30'
                              }`}
                            >
                              <div
                                className={`font-sans mb-1 ${
                                  activeCase.verdict === 'AC'
                                    ? 'text-emerald-400'
                                    : 'text-rose-400'
                                }`}
                              >
                                Your Output
                              </div>
                              <pre className="text-zinc-200 whitespace-pre-wrap">
                                {activeCase.actualOutput || '(empty)'}
                              </pre>
                            </div>
                            <div className="bg-zinc-950 border border-zinc-800 rounded p-2">
                              <div className="text-zinc-500 font-sans mb-1">Expected Output</div>
                              <pre className="text-zinc-200 whitespace-pre-wrap">
                                {activeCase.expectedOutput || '(empty)'}
                              </pre>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-zinc-500">
                  Write your solution above and click <strong>Submit</strong> to stream live
                  execution verdicts via SSE.
                </p>
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}