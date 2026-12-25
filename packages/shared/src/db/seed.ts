import { db, problems, testCases } from './index';

async function seed() {
  const [sumProblem] = await db
    .insert(problems)
    .values({
      slug: 'a-plus-b',
      title: 'A + B Problem',
      descriptionMd: 'Given two 64-bit integers `a` and `b`, print `a + b`.',
      difficulty: 'EASY',
      timeLimitMs: 2000,
      memoryLimitMb: 256,
    })
    .onConflictDoNothing()
    .returning();

  if (sumProblem) {
    await db.insert(testCases).values([
      { problemId: sumProblem.id, input: '15 27\n', expectedOutput: '42', isSample: true, orderIndex: 1 },
      { problemId: sumProblem.id, input: '-100 100\n', expectedOutput: '0', isSample: false, orderIndex: 2 },
      { problemId: sumProblem.id, input: '1000000000000 2000000000000\n', expectedOutput: '3000000000000', isSample: false, orderIndex: 3 },
    ]);
    console.log(`Seeded problem: ${sumProblem.slug} (${sumProblem.id})`);
  } else {
    console.log('Seed data already exists.');
  }
  process.exit(0);
}

seed().catch((err) => {
  console.error(err);
  process.exit(1);
});