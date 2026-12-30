/** Real synthetic Postgres compatibility check; no application database access. */
import { describe, expect, it } from 'vitest';
import { assertDbQuery, runDbQuery } from '../../service-bridge';

const value = process.env.GHOSTRUN_PG_TEST_URL;
(value ? describe : describe.skip)('Postgres compatibility fixture', () => {
  it('preserves the existing default driver and $1 binding', async () => {
    const url = new URL(value!);
    if (url.protocol !== 'postgres:' || url.hostname !== '127.0.0.1' ||
        url.username !== 'ghostrun_reader' || url.pathname !== '/ghostrun_fixture') throw new Error('Refusing non-fixture Postgres endpoint');
    const sql = 'SELECT id FROM contacts WHERE tenant_id = $1';
    const rows = await runDbQuery('GHOSTRUN_PG_TEST_URL', sql, ['alpha']);
    expect(rows).toEqual([{ id: 'mine' }]);
    await expect(assertDbQuery('GHOSTRUN_PG_TEST_URL',sql,'1',{assertType:'count',params:['alpha']})).resolves.toBeUndefined();
    await expect(assertDbQuery('GHOSTRUN_PG_TEST_URL',sql,'2',{assertType:'count',params:['alpha']})).rejects.toThrow(/db:assert count expected/);
    await expect(assertDbQuery('GHOSTRUN_PG_TEST_URL','SELECT id FROM contacts WHERE id=$1 AND tenant_id=$2','',{assertType:'empty',params:['other','alpha']})).resolves.toBeUndefined();
  });
});
