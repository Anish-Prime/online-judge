import 'dotenv/config';
import { eq } from 'drizzle-orm';
import { db, problems, testCases } from './index';

const SEED_PROBLEMS = [
  {
    slug: 'a-plus-b',
    title: 'A + B Problem',
    descriptionMd: 'Given two 64-bit integers `a` and `b`, print `a + b`.',
    difficulty: 'EASY' as const,
    timeLimitMs: 2000,
    memoryLimitMb: 256,
    cases: [
      { input: '2 3\n', expectedOutput: '5\n', isSample: true },
      { input: '-10 25\n', expectedOutput: '15\n', isSample: true },
      { input: '1000000000000 2000000000000\n', expectedOutput: '3000000000000\n', isSample: false },
    ],
  },
  {
    slug: 'two-sum',
    title: 'Two Sum',
    descriptionMd: `Given an integer \`n\`, a target integer \`target\`, and an array of \`n\` integers, print the **0-based indices** \`i j\` (\`i < j\`) of the two numbers that add up to \`target\`.

You may assume each input has exactly one solution.

**Input Format:**
Line 1: \`n target\`
Line 2: \`n\` space-separated integers`,
    difficulty: 'EASY' as const,
    timeLimitMs: 2000,
    memoryLimitMb: 256,
    cases: [
      { input: '4 9\n2 7 11 15\n', expectedOutput: '0 1\n', isSample: true },
      { input: '3 6\n3 2 4\n', expectedOutput: '1 2\n', isSample: true },
      { input: '2 6\n3 3\n', expectedOutput: '0 1\n', isSample: false },
      { input: '5 -8\n-1 -2 -3 -4 -5\n', expectedOutput: '2 4\n', isSample: false },
    ],
  },
  {
    slug: 'valid-parentheses',
    title: 'Valid Parentheses',
    descriptionMd: `Given a string \`s\` containing only the characters \`(\`, \`)\`, \`{\`, \`}\`, \`[\`, and \`]\`, print \`YES\` if the input string is valid, or \`NO\` otherwise.

A string is valid if open brackets are closed by the same type of brackets in the correct order.`,
    difficulty: 'EASY' as const,
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    cases: [
      { input: '()[]{}\n', expectedOutput: 'YES\n', isSample: true },
      { input: '(]\n', expectedOutput: 'NO\n', isSample: true },
      { input: '({[]})\n', expectedOutput: 'YES\n', isSample: false },
      { input: '([)]\n', expectedOutput: 'NO\n', isSample: false },
      { input: '(((\n', expectedOutput: 'NO\n', isSample: false },
    ],
  },
  {
    slug: 'maximum-subarray',
    title: 'Maximum Subarray Sum',
    descriptionMd: `Given an integer \`n\` followed by \`n\` integers, find the contiguous non-empty subarray with the largest sum and print its sum.

**Input Format:**
Line 1: \`n\`
Line 2: \`n\` space-separated integers`,
    difficulty: 'MEDIUM' as const,
    timeLimitMs: 2000,
    memoryLimitMb: 256,
    cases: [
      { input: '9\n-2 1 -3 4 -1 2 1 -5 4\n', expectedOutput: '6\n', isSample: true },
      { input: '1\n1\n', expectedOutput: '1\n', isSample: true },
      { input: '5\n5 4 -1 7 8\n', expectedOutput: '23\n', isSample: false },
      { input: '4\n-5 -2 -9 -1\n', expectedOutput: '-1\n', isSample: false },
    ],
  },
  {
    slug: 'merge-intervals',
    title: 'Merge Intervals',
    descriptionMd: `Given \`n\` intervals \`[start, end]\`, merge all overlapping intervals and print the resulting non-overlapping intervals sorted by start time, one per line.

**Input Format:**
Line 1: \`n\`
Next \`n\` lines: \`start end\``,
    difficulty: 'MEDIUM' as const,
    timeLimitMs: 2000,
    memoryLimitMb: 256,
    cases: [
      { input: '4\n1 3\n2 6\n8 10\n15 18\n', expectedOutput: '1 6\n8 10\n15 18\n', isSample: true },
      { input: '2\n1 4\n4 5\n', expectedOutput: '1 5\n', isSample: true },
      { input: '3\n6 8\n1 9\n2 4\n', expectedOutput: '1 9\n', isSample: false },
    ],
  },
];

async function seed() {
  for (const item of SEED_PROBLEMS) {
    const [existing] = await db
      .select()
      .from(problems)
      .where(eq(problems.slug, item.slug));

    if (existing) {
      console.log(`Skipped (already exists): ${item.slug}`);
      continue;
    }

    const [created] = await db
      .insert(problems)
      .values({
        slug: item.slug,
        title: item.title,
        descriptionMd: item.descriptionMd,
        difficulty: item.difficulty,
        timeLimitMs: item.timeLimitMs,
        memoryLimitMb: item.memoryLimitMb,
      })
      .returning();

    await db.insert(testCases).values(
      item.cases.map((tc, idx) => ({
        problemId: created.id,
        input: tc.input,
        expectedOutput: tc.expectedOutput,
        isSample: tc.isSample,
        orderIndex: idx + 1,
      }))
    );

    console.log(`Seeded problem: ${item.slug} (${item.cases.length} cases)`);
  }

  process.exit(0);
}

seed().catch((err) => {
  console.error(err);
  process.exit(1);
});