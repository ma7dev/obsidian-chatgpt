/** Capture timestamps always use the server clock, never a model-supplied date. */
export function captureTimestamp(now: Date, timezone = "UTC"): string {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  if (!Number.isFinite(now.getTime())) throw Error("Invalid server clock");
  const parts = Object.fromEntries(
    formatter.formatToParts(now).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}${parts.minute}`;
}
export function captureTitle(input: string): string {
  const title = input.normalize("NFC").replace(/\s+/gu, " ").trim();
  if (
    !title ||
    /[\p{Cc}\p{Cf}\\/:*?"<>|]/u.test(title) ||
    title.startsWith(".") ||
    title.endsWith(".") ||
    /\.md$/iu.test(title)
  )
    throw Error(
      "Provide a plain title without a path, control characters, or .md extension",
    );
  if (Buffer.byteLength(title, "utf8") > 180)
    throw Error("Title exceeds 180 UTF-8 bytes; shorten it explicitly");
  return title;
}
export function captureFilename(
  title: string,
  now: Date,
  ordinal = 1,
  timezone = "UTC",
  template = "{date} {time} {title}.md",
  agent?: string,
): string {
  if (!Number.isSafeInteger(ordinal) || ordinal < 1 || ordinal > 9999)
    throw Error("Capture collision limit exceeded");
  if (template.includes("{agent}") && !agent)
    throw Error("Filename template needs capture.agent");
  const [date, time] = captureTimestamp(now, timezone).split(" ");
  const values: Record<string, string> = {
    date,
    time,
    title: captureTitle(title),
    agent: agent ?? "",
  };
  const filename = template.replace(
    /\{(date|time|title|agent)\}/g,
    (_, key) => values[key],
  );
  const result =
    filename.slice(0, -3) + (ordinal === 1 ? "" : ` (${ordinal})`) + ".md";
  if (Buffer.byteLength(result, "utf8") > 255)
    throw Error("Generated filename exceeds 255 UTF-8 bytes");
  return result;
}
