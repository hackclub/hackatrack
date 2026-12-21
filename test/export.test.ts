import { describe, expect, it } from "vitest";
import { CSV_COLUMNS, csvField } from "../src/export.ts";
import { createProjectVia, makeApp, seedEvents, signIn, useDb } from "./helpers.ts";

const sql = useDb();

/** A small RFC 4180 reader, independent of the writer under test. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else field += ch;
  }
  return rows;
}

async function setup() {
  const ctx = makeApp(sql);
  const owner = await signIn(ctx.app, ctx.oidc, { sub: "owner" });
  const id = await createProjectVia(owner, "my site");
  return { ...ctx, owner, id };
}

describe("CSV export", () => {
  it("returns exactly the events in the date range with every stored field", async () => {
    const t = await setup();
    await seedEvents(sql, t.id, [
      { ts: "2026-11-30T23:00:00Z", visitor: "before" },
      {
        ts: "2026-12-02T10:00:00Z",
        visitor: "v1",
        path: "/pricing",
        referrer: "news.example.org",
        utmSource: "hn",
        country: "US",
        device: "Desktop",
        browser: "Chrome",
        os: "macOS",
      },
      {
        ts: "2026-12-03T10:00:00Z",
        visitor: "v2",
        type: "custom",
        name: "signup",
        props: { plan: "free" },
      },
      { ts: "2026-12-04T00:00:00Z", visitor: "after" },
    ]);
    const res = await t.owner.get(`/projects/${t.id}/export.csv?from=2026-12-01&to=2026-12-03`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="my-site-events.csv"',
    );
    const [header, ...rows] = parseCsv(await res.text());
    expect(header).toEqual([...CSV_COLUMNS]);
    expect(rows).toHaveLength(2);
    const record = (r: string[]) => Object.fromEntries(header!.map((h, i) => [h, r[i]]));
    expect(record(rows[0]!)).toEqual({
      ts: "2026-12-02T10:00:00.000Z",
      type: "pageview",
      name: "",
      path: "/pricing",
      referrer: "news.example.org",
      utm_source: "hn",
      utm_medium: "",
      utm_campaign: "",
      country: "US",
      region: "",
      city: "",
      timezone: "",
      device: "Desktop",
      browser: "Chrome",
      os: "macOS",
      visitor_id: "v1",
      props: "",
      engaged_seconds: "",
    });
    expect(record(rows[1]!)).toMatchObject({ type: "custom", name: "signup", visitor_id: "v2" });
    expect(JSON.parse(record(rows[1]!).props!)).toEqual({ plan: "free" });
  });

  it("includes region, city and the visible seconds of engagement events", async () => {
    const t = await setup();
    await sql`insert into cities (id, name, country, region, lat, lon)
              values (2950159, 'Berlin', 'DE', 'DE-BE', 52.52, 13.4)`;
    const berlin = { country: "DE", region: "DE-BE", cityId: 2950159 };
    await seedEvents(sql, t.id, [
      { ts: "2026-12-02T10:00:00Z", visitor: "v1", path: "/pricing", ...berlin },
      { ts: "2026-12-02T10:00:02Z", visitor: "v1", type: "engagement", seconds: 45, ...berlin },
    ]);
    const res = await t.owner.get(`/projects/${t.id}/export.csv?from=2026-12-01&to=2026-12-03`);
    const [header, ...rows] = parseCsv(await res.text());
    expect(header).toEqual([...CSV_COLUMNS]);
    expect(header).toEqual(expect.arrayContaining(["region", "city", "engaged_seconds"]));
    const record = (r: string[]) => Object.fromEntries(header!.map((h, i) => [h, r[i]]));
    expect(record(rows[0]!)).toMatchObject({
      type: "pageview",
      country: "DE",
      region: "DE-BE",
      city: "Berlin",
      engaged_seconds: "",
    });
    expect(record(rows[1]!)).toMatchObject({
      type: "engagement",
      visitor_id: "v1",
      city: "Berlin",
      engaged_seconds: "45",
    });
    // No coordinates and no city ID leave with the export.
    expect(JSON.stringify(rows)).not.toMatch(/52\.52|2950159/);
  });

  it("returns only the header row for an empty range", async () => {
    const t = await setup();
    const res = await t.owner.get(`/projects/${t.id}/export.csv?from=2026-12-01&to=2026-12-03`);
    expect(await res.text()).toBe(`${CSV_COLUMNS.join(",")}\r\n`);
  });

  it("exports everything retained when no dates are given", async () => {
    const t = await setup();
    const monthAgo = new Date(Date.now() - 40 * 86_400_000);
    await seedEvents(sql, t.id, [
      { ts: monthAgo, visitor: "old" },
      { ts: new Date(), visitor: "new" },
    ]);
    const rows = parseCsv(await (await t.owner.get(`/projects/${t.id}/export.csv`)).text());
    expect(rows).toHaveLength(3);
  });

  it("quotes commas, quotes and line breaks so values round-trip", async () => {
    const t = await setup();
    const tricky = 'a,b "quoted"\r\nnext line';
    await seedEvents(sql, t.id, [
      {
        ts: "2026-12-02T10:00:00Z",
        visitor: "v1",
        type: "custom",
        name: tricky,
        props: { note: tricky },
      },
    ]);
    const text = await (
      await t.owner.get(`/projects/${t.id}/export.csv?from=2026-12-01&to=2026-12-03`)
    ).text();
    const [header, row] = parseCsv(text);
    expect(row![header!.indexOf("name")]).toBe(tricky);
    expect(JSON.parse(row![header!.indexOf("props")]!)).toEqual({ note: tricky });
    expect(csvField("plain")).toBe("plain");
    expect(csvField(null)).toBe("");
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
  });

  it("streams an export larger than one cursor batch completely and in order", async () => {
    const t = await setup();
    const start = Date.parse("2026-12-02T00:00:00Z");
    await seedEvents(
      sql,
      t.id,
      Array.from({ length: 5001 }, (_, i) => ({
        ts: new Date(start + i * 1000),
        visitor: `v${i}`,
      })),
    );
    const rows = parseCsv(
      await (
        await t.owner.get(`/projects/${t.id}/export.csv?from=2026-12-02&to=2026-12-02`)
      ).text(),
    );
    expect(rows).toHaveLength(5002);
    expect(rows[1]![13]).toBe("v0");
    expect(rows[5001]![13]).toBe("v5000");
  });

  it("accepts a personal access token", async () => {
    const t = await setup();
    const html = await (await t.owner.post("/tokens", { name: "script" })).text();
    const token = /<pre>(pat_[A-Za-z0-9_-]+)<\/pre>/.exec(html)![1]!;
    const res = await t.app.request(`/projects/${t.id}/export.csv`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect((await t.app.request(`/projects/${t.id}/export.csv`)).status).toBe(401);
  });

  it("answers an invisible project exactly like a missing one, and rejects bad dates", async () => {
    const t = await setup();
    const stranger = await signIn(t.app, t.oidc, { sub: "stranger" });
    const hidden = await stranger.get(`/projects/${t.id}/export.csv`);
    const missing = await stranger.get("/projects/00000000-0000-4000-8000-000000000000/export.csv");
    expect(hidden.status).toBe(404);
    expect(await hidden.text()).toBe(await missing.text());
    const bad = await t.owner.get(`/projects/${t.id}/export.csv?from=yesterday`);
    expect(bad.status).toBe(400);
  });
});
