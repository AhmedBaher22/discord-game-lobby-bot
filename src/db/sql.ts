import { sql, type AnyColumn, type SQL } from 'drizzle-orm';

/**
 * `column = ANY($1::bigint[])` with the whole list as one parameter. Thousands of IDs as separate
 * parameters (what `inArray` sends) cost 20 to 45 ms per query to send and plan; one array costs
 * a few. For Discord ID columns only.
 */
export function anySnowflake(column: AnyColumn, ids: readonly string[]): SQL {
  return sql`${column} = ANY(${sql.param([...ids])}::bigint[])`;
}
