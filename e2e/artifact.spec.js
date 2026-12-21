import { test, expect } from "@playwright/test";
import { pathToFileURL } from "node:url";
import path from "node:path";

// Browser checks for the Claude artifact version (artifact/index.html).
// Claude is replaced by a stub, so these run offline and cost nothing.
const PAGE = pathToFileURL(path.resolve("artifact/index.html")).href;

async function open(page, mode = "ok") {
  await page.addInitScript((mode) => {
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
    const sample = async (prompt) => {
      window.__calls++;
      await new Promise((r) => setTimeout(r, 50));
      const fail = (code) => Object.assign(new Error(code), { code });
      if (mode === "denied") throw fail("not_granted");
      if (mode === "busy") throw fail("rate_limited");
      if (mode === "garbage") return { text: "Sorry, I could not do that." };
      if (prompt.includes("00000")) return { text: '{"valid":false}' };
      if (prompt.includes('"coffee"')) {
        if (moreFail) { moreFail = false; throw new Error("boom"); }
        return { text: JSON.stringify(mk(["coffee", "outdoors", "kids", "photo", "nightlife"])) };
      }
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
const cards = (page) => page.locator("section.card");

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
