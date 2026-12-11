import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs build script without type declarations
import { minifyTracker } from "../scripts/build-tracker.mjs";
import { makeApp, useDb } from "./helpers.ts";

const sql = useDb();
const minified = readFileSync(new URL("../tracker/t.min.js", import.meta.url), "utf8");

type Sent = Record<string, unknown>;

/** A minimal stand-in for a browser page, enough to run the snippet as shipped. */
function page(opts: {
  url: string;
  referrer?: string;
  storage?: Map<string, string> | "blocked";
  projectKey?: string | null;
  beacon?: boolean;
}) {
  const sent: Sent[] = [];
  const listeners: Record<string, () => void> = {};
  const location = new URL(opts.url);
  const storage = opts.storage ?? new Map<string, string>();
  const blocked = () => {
    throw new Error("SecurityError");
  };
  const record = (_url: string, body: string) => {
    sent.push(JSON.parse(body));
    return true;
  };
  const context = {
    document: {
      referrer: opts.referrer ?? "",
      currentScript: {
        src: "https://analytics.test/t.js",
        getAttribute: (name: string) =>
          name === "data-project"
            ? opts.projectKey === undefined
              ? "pk_test"
              : opts.projectKey
            : null,
      },
    },
    location,
    localStorage:
      storage === "blocked"
        ? { getItem: blocked, setItem: blocked }
        : {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => void storage.set(k, v),
          },
    navigator: opts.beacon === false ? {} : { sendBeacon: record },
    fetch: (url: string, init: { body: string }) => {
      record(url, init.body);
      return Promise.resolve();
    },
    history: {
      pushState(_state: unknown, _title: string, path: string) {
        location.href = new URL(path, location.href).href;
      },
    },
    addEventListener: (type: string, fn: () => void) => {
      listeners[type] = fn;
    },
    crypto: globalThis.crypto,
    Intl,
    URL,
    Uint8Array,
    JSON,
    window: {} as { analytics?: { track(name: string, props?: unknown): void } },
  };
  vm.runInNewContext(minified, context);
  return { sent, context, listeners, location };
}

describe("tracking snippet", () => {
  it("is the current build of tracker/t.js and stays under 2 KB", async () => {
    expect(minified).toBe(await minifyTracker());
    expect(Buffer.byteLength(minified)).toBeLessThan(2048);
  });

  it("is served at /t.js as cacheable JavaScript", async () => {
    const res = await makeApp(sql).app.request("/t.js");
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(res.headers.get("cache-control")).toContain("max-age");
    expect(await res.text()).toBe(minified);
  });

  it("records one page visit with path, referrer and timezone on a page load", () => {
    const p = page({
      url: "https://example.com/pricing?utm_source=hn",
      referrer: "https://news.test/x",
    });
    expect(p.sent).toHaveLength(1);
    expect(p.sent[0]).toMatchObject({
      key: "pk_test",
      type: "pageview",
      url: "https://example.com/pricing?utm_source=hn",
      referrer: "https://news.test/x",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(p.sent[0]!.visitor).toMatch(/^[0-9a-f]{32}$/);
  });

  it("records one page visit per route in a single-page app", () => {
    const p = page({ url: "https://example.com/" });
    p.context.history.pushState({}, "", "/about");
    p.context.history.pushState({}, "", "/about"); // same route again: not a new visit
    p.context.history.pushState({}, "", "/pricing");
    p.location.href = "https://example.com/about"; // browser back
    p.listeners.popstate!();
    expect(p.sent.map((e) => new URL(e.url as string).pathname)).toEqual([
      "/",
      "/about",
      "/pricing",
      "/about",
    ]);
    // In-app navigation reports the previous page as referrer, which the server treats as direct.
    expect(p.sent[1]!.referrer).toBe("https://example.com/");
  });

  it("reuses the visitor ID on a later visit in the same browser", () => {
    const storage = new Map<string, string>();
    const first = page({ url: "https://example.com/", storage });
    const later = page({ url: "https://example.com/again", storage });
    expect(later.sent[0]!.visitor).toBe(first.sent[0]!.visitor);
    expect([...storage.values()]).toEqual([first.sent[0]!.visitor]);
  });

  it("still records the visit when localStorage is unavailable", () => {
    const a = page({ url: "https://example.com/", storage: "blocked" });
    const b = page({ url: "https://example.com/", storage: "blocked" });
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0]!.visitor).toMatch(/^[0-9a-f]{32}$/);
    expect(b.sent[0]!.visitor).not.toBe(a.sent[0]!.visitor);
  });

  it("exposes analytics.track for custom events", () => {
    const p = page({ url: "https://example.com/" });
    p.context.window.analytics!.track("signup", { plan: "free" });
    expect(p.sent[1]).toMatchObject({ type: "custom", name: "signup", props: { plan: "free" } });
    expect(p.sent[1]!.visitor).toBe(p.sent[0]!.visitor);
  });

  it("falls back to fetch without sendBeacon, and does nothing without a project key", () => {
    expect(page({ url: "https://example.com/", beacon: false }).sent).toHaveLength(1);
    expect(page({ url: "https://example.com/", projectKey: null }).sent).toHaveLength(0);
  });
});
