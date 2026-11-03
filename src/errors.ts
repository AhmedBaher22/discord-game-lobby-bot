/** An expected problem the user can fix. Its message is safe to show them as-is. */
export class UserFacingError extends Error {
  override name = 'UserFacingError';
}
