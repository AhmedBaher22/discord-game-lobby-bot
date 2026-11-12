import { EnvError } from '../config/env.js';
import { UserFacingError } from '../errors.js';
import { IgdbError } from '../integrations/igdb/client.js';
import { ImportAlreadyRunningError } from '../integrations/igdb/importer.js';

/** Problems a person can fix from the message alone, so no stack trace is shown for them. */
const EXPECTED = [EnvError, UserFacingError, IgdbError, ImportAlreadyRunningError];

/** Runs a command-line tool, exiting with code 1 and a plain message when it fails. */
export async function runCli(main: () => Promise<void>): Promise<void> {
  try {
    await main();
  } catch (error) {
    console.error(
      EXPECTED.some((type) => error instanceof type) ? (error as Error).message : error,
    );
    process.exitCode = 1;
  }
}
