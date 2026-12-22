import { test, expect } from "@playwright/test";
import { pathToFileURL } from "node:url";
import path from "node:path";

// Browser checks for the Claude artifact version (artifact/index.html).
// Claude is replaced by a stub, so these run offline and cost nothing.
const PAGE = pathToFileURL(path.resolve("artifact/index.html")).href;

async function open(page, mode = "ok") {
  await page.addInitScript((mode) => {
    const local = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const toSunday = (7 - new Date().getDay()) % 7;
    const mk = (ids, n = 3) => ({
      zip: "18015", city: "Bethlehem", state: "PA", valid: true,
      lists: Object.fromEntries(ids.map((id) => [id, [...Array(n)].map((_, k) => ({
        name: `${id} <b>${k + 1}</b>`, area: "Southside", why: "Good.",
        rating: k ? null : 4.6, reviews: k ? null : 900, type: "Spot",
      }))])),
      sources: [{ title: "bad", url: "javascript:alert(1)" }, { title: "ok", url: "https://ok.com" }],
    });
    window.__calls = 0;
    let moreFail = mode === "morefail";
    window.__prompts = [];
    window.__opts = [];
    const sample = async (prompt, opts = {}) => {
      window.__calls++;
      window.__prompts.push(prompt);
      window.__opts.push(opts);
      await new Promise((r) => setTimeout(r, 50));
      const fail = (code) => Object.assign(new Error(code), { code });
      if (mode === "denied") throw fail("not_granted");
      if (mode === "busy") throw fail("rate_limited");
      if (mode === "garbage") return { text: "Sorry, I could not do that." };
      if (prompt.includes('"events"')) {
        if (mode === "eventfail" && !window.__eventsOk) throw new Error("boom");
        const ev = (name, date, url) => ({ name, venue: "Main St", date, time: "7 pm", why: "Fun.", url });
        const events = mode === "noevents" ? [] : [
          ev("Sunday fair", local(toSunday), "https://fair.example/"),
          ev("Last year's fest", "2020-01-04", "https://old.example/"),
          ev("Next month gig", local(toSunday + 20), "https://late.example/"),
          ev("Bad link show", local(toSunday), "javascript:alert(1)"),
          ev("No date show", null, "https://nodate.example/"),
        ];
        return { text: JSON.stringify({ lists: { events } }) };
      }
      if (prompt.includes("00000")) return { text: '{"valid":false}' };
      if (prompt.includes('"coffee"')) {
        if (moreFail) { moreFail = false; throw new Error("boom"); }
        const more = mk(["coffee", "outdoors", "kids", "photo", "nightlife"]);
        if (mode === "repeat") more.lists.coffee[0].name = "The SIGHTS <b>1</b>!";
        return { text: JSON.stringify(more) };
      }
      if (mode === "empty") return { text: JSON.stringify({ ...mk([]), lists: { sights: [], restaurants: [], gems: [] } }) };
      if (mode === "nocity") return { text: JSON.stringify({ ...mk(["sights", "restaurants", "gems"]), city: "" }) };
      if (mode === "stream") {
        const full = JSON.stringify(mk(["sights", "restaurants", "gems"]));
        opts.onText({ text: full.slice(0, full.indexOf('"restaurants"') + 40) });
        await new Promise((r) => (window.__finish = r));
        return { text: full };
      }
      if (mode === "refreshfail" && window.__failNow) throw new Error("boom");
      if (mode === "sparse") return { text: JSON.stringify({ ...mk([]), lists: { sights: [{ name: "Only one" }] } }) };
      const v = mk(["sights", "restaurants", "gems"]);
      return { text: "Here you go: " + JSON.stringify(v) };
    };
    sample.limits = async () => ({ webSearch: true });
    window.claude = mode === "none" ? { use: async () => null } : { use: async (n) => (n === "sample" ? sample : null) };
  }, mode);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(PAGE);
  return errors;
}
const zip = (page) => page.getByLabel("US zip code");
const go = async (page, z) => { await zip(page).fill(z); await page.getByRole("button", { name: "Go" }).click(); };
const cards = (page) => page.locator("section.card:not([data-card=events])");
const eventsCard = (page) => page.locator("section.card[data-card=events]");

test("artifact: zip search shows 3 cards, More adds 5, repeat search is cached", async ({ page }) => {
  const errors = await open(page);
  await go(page, "18015");
  await expect(page.getByRole("heading", { name: "Bethlehem, PA 18015" })).toBeVisible();
  await expect(cards(page)).toHaveCount(3);
  await expect(cards(page).locator("li")).toHaveCount(9);
  await expect(cards(page).locator(".nm").first()).toHaveText("sights <b>1</b>"); // escaped, not HTML
  await expect(page.locator(".src a")).toHaveCount(1); // javascript: link dropped
  await expect(cards(page).locator("li a").first()).toHaveAttribute("href", /^https:\/\/www\.google\.com\/maps\/search\//);
  await page.getByRole("button", { name: /More:/ }).click();
  await expect(cards(page).locator("li")).toHaveCount(24);
  await page.reload();
  await go(page, "18015");
  await expect(cards(page).locator("li")).toHaveCount(24);
  expect(await page.evaluate(() => window.__calls)).toBe(0);
  expect(errors).toEqual([]);
});

test("artifact: zip box keeps only digits and validates", async ({ page }) => {
  await open(page);
  await zip(page).fill("PA 18015");
  await expect(zip(page)).toHaveValue("18015");
  await zip(page).fill("18015-1234");
  await expect(zip(page)).toHaveValue("18015");
  await go(page, "123");
  await expect(page.getByText("Please enter a 5-digit US zip code.")).toBeVisible();
  await go(page, "00000");
  await expect(page.getByText(/doesn't look like a US zip code/)).toBeVisible();
});

for (const [mode, text] of [
  ["none", /Claude is not available/],
  ["denied", /access was declined/],
  ["busy", /Claude is busy/],
  ["garbage", /Something went wrong/],
]) {
  test(`artifact: clear message when Claude is ${mode}`, async ({ page }) => {
    const errors = await open(page, mode);
    await go(page, "18015");
    await expect(page.locator("#msg")).toHaveText(text);
    await expect(page.getByRole("button", { name: "Go" })).toBeEnabled();
    expect(errors).toEqual([]);
  });
}

test("artifact: short lists show what was found", async ({ page }) => {
  await open(page, "sparse");
  await go(page, "18015");
  await expect(cards(page).locator("li")).toHaveCount(1);
  await expect(page.getByText("Not enough well-reviewed places found here.")).toHaveCount(2);
});

test("artifact: More can be retried after a failure", async ({ page }) => {
  await open(page, "morefail");
  await go(page, "18015");
  await page.getByRole("button", { name: /More:/ }).click();
  await page.getByRole("button", { name: /Tap to retry/ }).click();
  await expect(cards(page).locator("li")).toHaveCount(24);
});

test("artifact: no sideways scroll", async ({ page }) => {
  await open(page);
  await go(page, "18015");
  await page.getByRole("button", { name: /More:/ }).click();
  await expect(cards(page).locator("li")).toHaveCount(24);
  const w = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(w).toBeLessThanOrEqual(0);
});

test("artifact: This weekend shows only events dated this weekend", async ({ page }) => {
  await open(page);
  await go(page, "18015");
  await expect(eventsCard(page).locator(".nm")).toHaveText(["Sunday fair", "Bad link show"]);
  await expect(eventsCard(page).locator("a").first()).toHaveAttribute("href", "https://fair.example/");
  await expect(eventsCard(page).locator("a").nth(1)).toHaveAttribute("href", /^https:\/\/www\.google\.com\/search/);
});

for (const [day, from, to] of [
  ["2026-12-22", "2026-12-25", "2026-12-27"], // Tuesday
  ["2026-12-25", "2026-12-25", "2026-12-27"], // Friday
  ["2026-12-26", "2026-12-26", "2026-12-27"], // Saturday
  ["2026-12-27", "2026-12-27", "2026-12-27"], // Sunday
  ["2026-12-30", "2027-01-01", "2027-01-03"], // across the year end
]) {
  test(`artifact: weekend seen from ${day}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(`${day}T12:00:00`));
    await open(page);
    await go(page, "18015");
    await expect(cards(page).locator("li")).toHaveCount(9);
    const p = await page.evaluate(() => window.__prompts.find((x) => x.includes('"events"')));
    expect(p).toContain(`from ${from} to ${to} `);
  });
}

test("artifact: no events and failed events are told apart, and failure can be retried", async ({ page, context }) => {
  await open(page, "noevents");
  await go(page, "18015");
  await expect(eventsCard(page)).toContainText("No events confirmed");
  const p2 = await context.newPage();
  await open(p2, "eventfail");
  await go(p2, "18016");
  await expect(cards(p2).locator("li")).toHaveCount(9); // places are not affected
  await p2.evaluate(() => (window.__eventsOk = true));
  await eventsCard(p2).getByRole("button", { name: "Try again" }).click();
  await expect(eventsCard(p2).locator("li")).toHaveCount(2);
});

test("artifact: a place is never repeated under More", async ({ page }) => {
  await open(page, "repeat");
  await go(page, "18015");
  await page.getByRole("button", { name: /More:/ }).click();
  await expect(cards(page).locator("li")).toHaveCount(23);
  await expect(page.locator(".nm", { hasText: /^the sights/i })).toHaveCount(0);
  const p = await page.evaluate(() => window.__prompts.find((x) => x.includes('"coffee"')));
  expect(p).toContain("already been shown these");
  expect(p).toContain("gems <b>3</b>");
});

test("artifact: an empty answer is not remembered", async ({ page }) => {
  await open(page, "empty");
  await go(page, "18015");
  await expect(page.getByText("Not enough well-reviewed places found here.")).toHaveCount(3);
  const core = () => page.evaluate(() => window.__prompts.filter((x) => x.includes('"sights"')).length);
  expect(await core()).toBe(1);
  await go(page, "18015");
  await expect.poll(core).toBe(2);
  expect(await page.evaluate(() => window.__opts.every((o) => o.cache === false))).toBe(true);
});

test("artifact: Search again asks afresh, and keeps the old picks if it fails", async ({ page }) => {
  await open(page, "refreshfail");
  await go(page, "18015");
  const again = page.getByRole("button", { name: "Search again" });
  await again.click();
  await expect.poll(() => page.evaluate(() => window.__calls)).toBe(4); // places + events, twice
  await expect(again).toBeVisible();
  await page.evaluate(() => (window.__failNow = true));
  await again.click();
  await expect(page.locator("#msg")).toHaveText(/Something went wrong/);
  await expect(cards(page).locator("li")).toHaveCount(9);
  await expect(page.getByRole("button", { name: "Go" })).toBeEnabled();
});

test("artifact: a real zip still works when the city is missing", async ({ page }) => {
  await open(page, "nocity");
  await go(page, "18015");
  await expect(page.getByRole("heading", { name: "Zip code 18015" })).toBeVisible();
  await expect(cards(page).locator("li")).toHaveCount(9);
});

test("artifact: each list shows as soon as it is ready", async ({ page }) => {
  await open(page, "stream");
  await go(page, "18015");
  await expect(cards(page).locator("li")).toHaveCount(3); // sights only, the rest still loading
  await expect(cards(page).nth(1).locator(".sk")).toHaveCount(3);
  await page.evaluate(() => window.__finish());
  await expect(cards(page).locator("li")).toHaveCount(9);
});
