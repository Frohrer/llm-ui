import { test, expect } from "@playwright/test";

// A question Gorbachev asked in a Telegram thread, answered from ai.home.
// Every /api call is mocked, like cronclaw-resume.spec.ts:
// `npx vite build && npx vite preview`, then
// BASE_URL=http://localhost:4173 npx playwright test e2e/cronclaw-chat-ask.spec.ts --project=desktop-chrome

const at = Date.now() - 60_000;
const thread = (o: { ask: { id: number; question: string } | null; reply?: boolean }) => ({
  id: "tg", title: "Rename", repo: null, repoCreated: false, origin: "telegram:42", working: true, ask: o.ask,
  messages: [
    { id: "1", role: "user", text: "rename the repo", html: "<p>rename the repo</p>", files: [], at, error: null },
    ...(o.reply ? [{ id: "2", role: "assistant", text: "Renamed to gorbi.", html: "<p>Renamed to gorbi.</p>", files: [], at: Date.now(), error: null }] : []),
  ],
});

test("a question carried by Telegram shows in the thread, and a reply answers it", async ({ page }) => {
  let state: "asking" | "answered" | "replied" = "asking";
  const posted: unknown[] = [];

  await page.route("**/api/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    if (p === "/api/user") return route.fulfill({ json: { id: 1, email: "fred@example.com", is_admin: true } });
    if (p === "/api/cronclaw/_access") return route.fulfill({ json: { allowed: true, via: "lan" } });
    if (p === "/api/cronclaw/asks") return route.fulfill({ json: { asks: [] } });
    if (p === "/api/cronclaw/chat/tg" && route.request().method() === "POST") {
      posted.push(route.request().postDataJSON());
      state = "answered";
      return route.fulfill({ status: 202, json: { ok: true, working: true, answered: 7 } });
    }
    if (p === "/api/cronclaw/chat/tg") {
      if (state === "asking") return route.fulfill({ json: thread({ ask: { id: 7, question: "Call it gorbi?" } }) });
      return route.fulfill({ json: thread({ ask: null, reply: state === "replied" }) });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto("/cronclaw/chat/tg");
  await expect(page.getByText("Call it gorbi?")).toBeVisible();

  await page.getByPlaceholder("Message Gorbachev").fill("yes");
  await page.getByRole("button", { name: "Send" }).click();

  // The answer stays with its question, even after the server stops reporting the ask.
  await expect(page.getByText("Answered")).toBeVisible();
  await page.waitForTimeout(2_500);
  await expect(page.getByText("Call it gorbi?")).toHaveCount(1);
  await expect(page.getByText("yes", { exact: true })).toBeVisible();
  expect(posted).toEqual([{ text: "yes" }]);

  // Once he replies, the local copy goes.
  state = "replied";
  await expect(page.getByText("Renamed to gorbi.")).toBeVisible({ timeout: 5_000 });
  await expect(page.getByText("Answered")).toHaveCount(0);
});
