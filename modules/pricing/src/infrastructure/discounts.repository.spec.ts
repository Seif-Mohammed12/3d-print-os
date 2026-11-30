import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import { PostgresDiscountsRepository } from './discounts.repository';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';

/** A pool whose client fails every data statement, so session control (BEGIN, set_config) succeeds. */
function failingPool(error: Error): { pool: Pool; statements: string[] } {
  const statements: string[] = [];
  const query = async (text: string) => {
    statements.push(text.trim());
    const isSessionControl =
      /^(BEGIN|COMMIT|ROLLBACK)$/.test(text.trim()) || text.includes('set_config');
    if (!isSessionControl) throw error;
    return { rows: [], rowCount: 0 };
  };
  const pool = {
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as Pool;
  return { pool, statements };
}

describe('PostgresDiscountsRepository', () => {
  it('incrementUsage passes a database error to the caller', async () => {
    const error = new Error('connection terminated');
    const { pool, statements } = failingPool(error);

    await expect(new PostgresDiscountsRepository(pool).incrementUsage(ID, TENANT)).rejects.toBe(
      error,
    );
    expect(statements).toContain('ROLLBACK');
    expect(statements).not.toContain('COMMIT');
  });

  it('delete passes a database error to the caller', async () => {
    const error = new Error('connection terminated');
    const { pool, statements } = failingPool(error);

    await expect(new PostgresDiscountsRepository(pool).delete(ID, TENANT)).rejects.toBe(error);
    expect(statements).toContain('ROLLBACK');
    expect(statements).not.toContain('COMMIT');
  });
});
