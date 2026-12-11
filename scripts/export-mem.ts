// Exports growing slices of the scripts/perf.ts database to show memory does not grow with size.
// Usage (after scripts/perf.ts): node --expose-gc --max-old-space-size=96 --import tsx scripts/export-mem.ts
import { connect } from "../src/db.ts";
import { exportCsv } from "../src/export.ts";

const sql = connect("postgres://postgres:postgres@localhost:54329/analytics_perf");
const [p] = await sql`select id from projects where name = 'big'`;
const mb = (n: number) => `${(n / 1048576).toFixed(0)} MB`;
for (const days of [10, 30, 91, 91]) {
  globalThis.gc?.();
  const before = process.memoryUsage();
  let peakHeap = before.heapUsed,
    peakRss = before.rss,
    rows = 0;
  const range = {
    from: new Date(Date.now() - days * 86400000),
    to: new Date(Date.now() + 86400000),
  };
  const reader = exportCsv(sql, p as never, range).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const b of value) if (b === 10) rows++;
    const m = process.memoryUsage();
    peakHeap = Math.max(peakHeap, m.heapUsed);
    peakRss = Math.max(peakRss, m.rss);
  }
  console.log(
    `${String(rows - 1).padStart(8)} rows: heap before ${mb(before.heapUsed)}, peak heap ${mb(peakHeap)}, peak rss ${mb(peakRss)}`,
  );
}
await sql.end();
