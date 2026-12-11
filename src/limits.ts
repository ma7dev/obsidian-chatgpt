export const MAX_NOTE_BYTES = 1024 * 1024;
export const READ_PAGE_BYTES = 16 * 1024;
// JSON escaping can use six wire bytes per content byte, plus envelope overhead.
export const MAX_RPC_BYTES = 6 * MAX_NOTE_BYTES + 64 * 1024;
export function assertNoteSize(content: string, maximum = MAX_NOTE_BYTES) {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > maximum)
    throw Error(
      `Note is ${bytes} UTF-8 bytes; maximum is ${maximum} bytes. Nothing was truncated or saved.`,
    );
  // Lone surrogates cannot round-trip through UTF-8 without replacement.
  if (Buffer.from(content, "utf8").toString("utf8") !== content)
    throw Error("Note contains invalid Unicode; nothing was saved.");
  return bytes;
}
