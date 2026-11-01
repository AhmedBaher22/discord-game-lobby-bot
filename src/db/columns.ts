import { customType } from 'drizzle-orm/pg-core';

/**
 * Discord IDs: bigint in Postgres, string in TypeScript, because JS numbers can't hold them safely.
 * Some drivers return bigint columns as BigInt, so reads convert explicitly.
 */
export const snowflake = customType<{ data: string; driverData: string | bigint }>({
  dataType: () => 'bigint',
  fromDriver: (value) => String(value),
});
