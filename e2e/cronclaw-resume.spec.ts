import { test, expect } from "@playwright/test";

// A run that's already in progress: the GET returns timeline A and the byte
// offset it ends at; the panel must show A, then resume the stream from that
// offset so entry B follows with no gap and no repeat.
//
// Every /api call is mocked in the browser, so this needs only the built
// client: `npx vite build && npx vite preview`, then
// BASE_URL=http://localhost:4173 npx playwright test e2e/cronclaw-resume.spec.ts --project=desktop-chrome
// The proxy half (?from= becoming Last-Event-ID) is covered by tests/cronclaw-proxy.test.ts.

const SOURCE_SIZE = 4096;
const lamp = { tone: "yellow", word: "running", title: "running" };
const run = {
  id: "r-live", taskId: "deps-bump", owner: "fred", triggerKind: "manual", claimedAt: Date.now() - 60_000,
  dispatchAfter: Date.now() - 60_000, startedAt: Date.now() - 60_000, status: "running", verdict: "pending",
  pushed: false, lamp,
};

test("live run renders the fetched timeline, then streamed entries from sourceSize", async ({ page }) => {
  const streamUrls: string[] = [];

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;

    if (p === "/api/user") return route.fulfill({ json: { id: 1, email: "fred@example.com", is_admin: true } });
    if (p === "/api/cronclaw/_access") return route.fulfill({ json: { allowed: true, via: "lan" } });
    if (p === "/api/cronclaw/asks") return route.fulfill({ json: { asks: [] } });
    if (p === "/api/cronclaw/runs/r-live") {
      return route.fulfill({
        json: {
          run, task: null, live: true, queued: 0, transcriptBytes: SOURCE_SIZE + 37,
          transcript: { stats: {}, footer: null, init: null, sourceSize: SOURCE_SIZE },
          changes: [],
          html: { timeline: '<div class="entry"><p>Entry A</p></div>', changes: "", usage: "" },
        },
      });
    }
    if (p === "/api/cronclaw/runs/r-live/stream") {
      streamUrls.push(url.search);
      // Mirrors Cronclaw: only entries after the requested offset.
      const from = Number(url.searchParams.get("from") ?? NaN);
      const body = from === SOURCE_SIZE
        ? `id: ${SOURCE_SIZE + 37}\nevent: entry\ndata: <div class="entry"><p>Entry B</p></div>\n\n`
        : `id: 1\nevent: entry\ndata: <p>Wrong offset</p>\n\n`;
      return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto("/cronclaw/runs/r-live");

  const timeline = page.getByTestId("live-timeline");
  await expect(timeline.getByText("Entry A")).toBeVisible();
  await expect(timeline.getByText("Entry B")).toBeVisible();
  await expect(timeline.getByText("Wrong offset")).toHaveCount(0);

  const text = await timeline.innerText();
  expect(text.indexOf("Entry A")).toBeLessThan(text.indexOf("Entry B"));
  expect(text.match(/Entry A/g)).toHaveLength(1);
  expect(streamUrls[0]).toBe(`?from=${SOURCE_SIZE}`);
});

test("live run with no transcript yet streams from the start", async ({ page }) => {
  const streamUrls: string[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p === "/api/user") return route.fulfill({ json: { id: 1, email: "fred@example.com", is_admin: true } });
    if (p === "/api/cronclaw/_access") return route.fulfill({ json: { allowed: true, via: "lan" } });
    if (p === "/api/cronclaw/asks") return route.fulfill({ json: { asks: [] } });
    if (p === "/api/cronclaw/runs/r-new") {
      return route.fulfill({
        json: { run: { ...run, id: "r-new" }, task: null, live: true, queued: 0, transcriptBytes: null, transcript: null, changes: [],
          html: { timeline: null, changes: "", usage: "" } },
      });
    }
    if (p === "/api/cronclaw/runs/r-new/stream") {
      streamUrls.push(url.search);
      return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `id: 20\nevent: entry\ndata: <p>First entry</p>\n\n` });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto("/cronclaw/runs/r-new");
  await expect(page.getByTestId("live-timeline").getByText("First entry")).toBeVisible();
  expect(streamUrls[0]).toBe("");
});
