import type { Sql } from "./db.ts";
import type { VisibleProject } from "./projects.ts";
import type { Range } from "./reports.ts";

export const CSV_COLUMNS = [
  "ts",
  "type",
  "name",
  "path",
  "referrer",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "country",
  "timezone",
  "device",
  "browser",
  "os",
  "visitor_id",
  "props",
] as const;

/** RFC 4180 quoting: fields with a comma, quote or line break are quoted, quotes doubled. */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s = value instanceof Date ? value.toISOString() : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/**
 * Streams a project's raw events as CSV. Rows are read through a database cursor and
 * written as they arrive, so memory use does not grow with the size of the export.
 */
export function exportCsv(
  sql: Sql,
  project: VisibleProject,
  range: Range,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const cursor = sql`
    select ts, type, name, path, referrer_host as referrer, utm_source, utm_medium, utm_campaign,
           country, timezone, device, browser, os, visitor_id, props::text as props
    from events
    where project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}
    order by ts`.cursor(2000);
  const batches = cursor[Symbol.asyncIterator]();
  let headerSent = false;

  return new ReadableStream<Uint8Array>({
    // pull() is only called when the consumer wants more, which gives backpressure:
    // a slow download slows the cursor instead of filling memory.
    async pull(controller) {
      if (!headerSent) {
        headerSent = true;
        controller.enqueue(encoder.encode(`${CSV_COLUMNS.join(",")}\r\n`));
        return;
      }
      const { done, value } = await batches.next();
      if (done) {
        controller.close();
        return;
      }
      let chunk = "";
      for (const row of value) {
        chunk += `${CSV_COLUMNS.map((col) => csvField(row[col])).join(",")}\r\n`;
      }
      controller.enqueue(encoder.encode(chunk));
    },
    async cancel() {
      await batches.return?.();
    },
  });
}
