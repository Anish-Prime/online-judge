import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  boolean,
  timestamp,
  index,
  jsonb,
} from 'drizzle-orm/pg-core';
import type { TestCaseResult } from '../queue';

export const problems = pgTable('problems', {
  id: uuid('id').defaultRandom().primaryKey(),
  slug: varchar('slug', { length: 100 }).notNull().unique(),
  title: varchar('title', { length: 200 }).notNull(),
  descriptionMd: text('description_md').notNull(),
  difficulty: varchar('difficulty', { length: 10 }).notNull(), // EASY | MEDIUM | HARD
  timeLimitMs: integer('time_limit_ms').notNull().default(2000),
  memoryLimitMb: integer('memory_limit_mb').notNull().default(256),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const testCases = pgTable('test_cases', {
  id: uuid('id').defaultRandom().primaryKey(),
  problemId: uuid('problem_id')
    .notNull()
    .references(() => problems.id, { onDelete: 'cascade' }),
  input: text('input').notNull(),
  expectedOutput: text('expected_output').notNull(),
  isSample: boolean('is_sample').notNull().default(false),
  orderIndex: integer('order_index').notNull(),
});

export const submissions = pgTable(
  'submissions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    problemId: uuid('problem_id')
      .notNull()
      .references(() => problems.id, { onDelete: 'cascade' }),
    language: varchar('language', { length: 20 }).notNull(),
    sourceCode: text('source_code').notNull(),
    status: varchar('status', { length: 20 }).notNull().default('QUEUED'),
    // QUEUED | RUNNING | AC | WA | TLE | MLE | CE | RE | IE
    runtimeMs: integer('runtime_ms'),
    passedTestCases: integer('passed_test_cases').notNull().default(0),
    totalTestCases: integer('total_test_cases').notNull().default(0),
    errorOutput: text('error_output'),
    testCaseResults: jsonb('test_case_results').$type<TestCaseResult[]>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_submissions_problem_status').on(table.problemId, table.status),
  ]
);