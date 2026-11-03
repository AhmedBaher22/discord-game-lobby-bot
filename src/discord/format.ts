/** Discord rejects messages longer than this. */
export const MESSAGE_LIMIT = 2_000;

/** Joins as many whole lines as fit, then says how many were left out. */
export function fitLines(lines: readonly string[], limit = MESSAGE_LIMIT): string {
  const kept: string[] = [];
  let length = 0;
  for (const [index, line] of lines.entries()) {
    const remaining = lines.length - index;
    const note = `...and ${remaining} more`;
    const next = length + line.length + 1;
    // Unless this is the last line, leave room for the note a later line might need.
    if ((remaining === 1 ? next : next + note.length + 1) > limit) {
      kept.push(note);
      break;
    }
    kept.push(line);
    length = next;
  }
  return kept.join('\n');
}
