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
      const typed = /The visitor typed "([^"]*)"/.exec(prompt)?.[1];
      if (typed) {
        const at = (city, state) => ({ ...mk(["sights", "restaurants", "gems"]), zip: undefined, city, state });
        const reply = {
          springfield: { options: [{ city: "Springfield", state: "IL" }, { city: "Springfield", state: "MO" }, { city: "Springfield", state: "IL" }, { city: "<i>x</i>", state: "MA" }, null] },
          "springfield, mo": at("Springfield", "MO"),
          nowhereville: { valid: false },
          "long lake": at("LakeChargoggagoggmanchauggagoggchaubunagungamaugg", "MA"),
        }[typed.toLowerCase()] || at("Orlando", "FL");
        const text = JSON.stringify(reply);
        if (mode === "slow" && typed === "Orlndo") await new Promise((r) => (window.__finish = r));
        if (mode === "namestream") {
          opts.onText({ text: text.slice(0, 12) });
          opts.onText({ text: text.slice(0, text.indexOf('"lists"') + 9) });
          await new Promise((r) => (window.__finish = r));
        }
        return { text };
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
const zip = (page) => page.getByLabel("US city, place or zip code");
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

for (const typed of ["18015", " 18015 ", "18015-1234", "180151234", "PA 18015", "Bethlehem, PA 18015-1234", "Bethlehem PA 18015, USA"]) {
  test(`artifact: "${typed}" is a zip search`, async ({ page }) => {
    await open(page);
    await go(page, typed);
    await expect(page.getByRole("heading", { name: "Bethlehem, PA 18015" })).toBeVisible();
    expect(await page.evaluate(() => window.__prompts.every((p) => p.includes("US zip code 18015")))).toBe(true);
  });
}

test("artifact: input that is neither a zip nor a name is explained", async ({ page }) => {
  await open(page);
  for (const bad of ["", "123", "180156", "!!", "x"]) {
    await go(page, bad);
    await expect(page.getByText("Please enter a US city or place name, or a 5-digit zip code.")).toBeVisible();
  }
  expect(await page.evaluate(() => window.__calls)).toBe(0);
  await go(page, "00000");
  await expect(page.getByText(/doesn't look like a US zip code/)).toBeVisible();
});

test("artifact: a place name works like a zip code", async ({ page }) => {
  const errors = await open(page);
  await go(page, "orlando");
  await expect(page.getByRole("heading", { name: "Orlando, FL", exact: true })).toBeVisible();
  await expect(cards(page).locator("li")).toHaveCount(9);
  await expect(eventsCard(page).locator("li")).toHaveCount(2);
  await page.getByRole("button", { name: /More:/ }).click();
  await expect(cards(page).locator("li")).toHaveCount(24);
  const prompts = await page.evaluate(() => window.__prompts);
  expect(prompts).toHaveLength(3);
  expect(prompts.find((p) => p.includes('"events"'))).toContain("15 miles of Orlando, FL happening");
  expect(prompts.find((p) => p.includes('"coffee"'))).toContain('around "Orlando, FL"');
  expect(prompts.join()).not.toMatch(/zip code|undefined|null\./);
  const href = await cards(page).locator("li a").first().getAttribute("href");
  expect(decodeURIComponent(href)).toMatch(/Southside Orlando, FL$/);
  // Any spelling of the same place, and its recent button, reuse the answer.
  await page.reload();
  for (const again of ["ORLANDO", "Orlando, FL"]) {
    await go(page, again);
    await expect(cards(page).locator("li")).toHaveCount(24);
  }
  await page.locator("#recent").getByRole("button", { name: "Orlando, FL" }).click();
  await expect(cards(page).locator("li")).toHaveCount(24);
  await expect(page.locator("#recent button")).toHaveCount(1);
  expect(await page.evaluate(() => window.__calls)).toBe(0);
  await page.getByRole("button", { name: "Search again" }).click();
  await expect.poll(() => page.evaluate(() => window.__calls)).toBe(2);
  await expect(cards(page).locator("li")).toHaveCount(9);
  expect(errors).toEqual([]);
});

test("artifact: a name shared by several places asks which one", async ({ page }) => {
  await open(page);
  await go(page, "Springfield");
  await expect(page.locator("#msg")).toHaveText('"Springfield" could mean a few US places. Pick one:');
  await expect(page.locator(".pick button")).toHaveText(["Springfield, IL", "Springfield, MO", "<i>x</i>, MA"]);
  await expect(page.locator("#recent button")).toHaveCount(0);
  await page.getByRole("button", { name: "Springfield, MO" }).click();
  await expect(page.getByRole("heading", { name: "Springfield, MO" })).toBeVisible();
  await expect(cards(page).locator("li")).toHaveCount(9);
  await expect(page.locator(".pick")).toHaveCount(0);
  // Picking one does not decide what plain "Springfield" means next time.
  await go(page, "Springfield");
  await expect(page.locator(".pick button")).toHaveCount(3);
});

test("artifact: an unknown place name is explained", async ({ page }) => {
  await open(page);
  await go(page, "Nowhereville");
  await expect(page.locator("#msg")).toHaveText(/Couldn't find "Nowhereville" in the US/);
  await expect(page.locator("section.card")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Go" })).toBeEnabled();
});

test("artifact: events start as soon as the named place is known", async ({ page }) => {
  await open(page, "namestream");
  await go(page, "orlando");
  await expect(page.getByRole("heading", { name: "Orlando, FL" })).toBeVisible();
  await expect(eventsCard(page).locator("li")).toHaveCount(2);
  await expect(cards(page).locator("li")).toHaveCount(0);
  await page.evaluate(() => window.__finish());
  await expect(cards(page).locator("li")).toHaveCount(9);
  expect(await page.evaluate(() => window.__calls)).toBe(2);
});

test("artifact: a running search can be replaced, and the late answer is ignored", async ({ page }) => {
  await open(page, "slow");
  await go(page, "Orlndo");
  await expect(cards(page).locator(".sk").first()).toBeVisible();
  await page.getByRole("button", { name: "Go" }).click(); // same search again: no extra call
  await zip(page).press("Enter");
  expect(await page.evaluate(() => window.__calls)).toBe(1);
  await zip(page).fill("Springfield, MO");
  await zip(page).press("Enter");
  await expect(page.getByRole("heading", { name: "Springfield, MO" })).toBeVisible();
  await expect(cards(page).locator("li")).toHaveCount(9);
  await page.evaluate(() => window.__finish());
  await page.waitForTimeout(200);
  await expect(page.getByRole("heading", { name: "Springfield, MO" })).toBeVisible();
  await expect(page.locator("#recent button")).toHaveText(["Springfield, MO"]);
  await expect(page.locator("#msg")).toHaveText("");
  // Once finished, the first search can be run again.
  await go(page, "Orlndo");
  await expect.poll(() => page.evaluate(() => window.__calls)).toBe(4);
});

test("artifact: a very long place name wraps instead of being cut off", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await open(page);
  await go(page, "long lake");
  const h = page.locator(".where h2");
  await expect(h).toContainText("LakeChar");
  await expect(cards(page).locator("li")).toHaveCount(9);
  await expect(eventsCard(page).locator("li")).toHaveCount(2); // the page has stopped redrawing
  for (const el of [h, page.locator("#recent button")]) {
    const b = await el.boundingBox();
    expect(b.x + b.width).toBeLessThanOrEqual(320);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("artifact: quotes and markup in the box stay harmless", async ({ page }) => {
  await open(page);
  await go(page, 'Coeur d\'Alene" <img src=x>');
  await expect(cards(page).locator("li")).toHaveCount(9);
  expect(await page.evaluate(() => window.__prompts[0])).toContain("\"Coeur d'Alene img srcx\"");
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
