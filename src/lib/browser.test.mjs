import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";

const origin = new URL(process.env.TEST_ORIGIN ?? "http://127.0.0.1:3000");
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname));

test("portfolio navigation and keyboard interaction", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());

  async function openPage(context, options) {
    const page = await browser.newPage({ baseURL: origin.origin, ...options });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.name));
    await page.route("https://www.googletagmanager.com/**", (route) => route.abort());
    context.after(async () => {
      await page.close();
      assert.deepEqual(errors, []);
    });
    return page;
  }

  await t.test("saved theme survives reload and client-side navigation", async (context) => {
    const page = await openPage(context, { colorScheme: "light" });
    await page.goto("/");
    await page.getByRole("button", { name: "다크 모드로 전환" }).click();
    const lightToggle = page.getByRole("button", { name: "라이트 모드로 전환" });
    await lightToggle.waitFor();
    await page.waitForFunction(() => !document.documentElement.classList.contains("theme-circle-transition"));

    await page.reload();
    await lightToggle.waitFor();
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.waitForURL("**/projects");
    await page.locator('main a[href="/projects/project/udidura"]').first().click();
    await page.getByRole("tab", { name: "INFO" }).click();
    await page.getByRole("link", { name: "Archive" }).click();
    await page.waitForURL("**/projects");
    await lightToggle.waitFor();
    assert.equal(await page.locator("html.dark").count(), 1);
  });

  for (const width of [390, 1440]) {
    await t.test(`${width}px`, async (context) => {
      const page = await openPage(context, {
        viewport: { width, height: 900 }, reducedMotion: "reduce",
      });
      const visit = async (path) => {
        await page.goto(path, { waitUntil: "domcontentloaded" });
        await page.locator("header button[aria-pressed]").first().waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      };

      await visit("/");
      const school = page.locator('#education a[href="https://www.donghwa.hs.kr/"]');
      assert.equal(await school.textContent(), "동화고등학교");
      const logo = await page.locator('#education img[alt="동화고등학교 로고"]').getAttribute("src");
      assert.ok(decodeURIComponent(logo).includes("/about/highschool.png"));
      const theme = page.locator("header button[aria-pressed]").first();
      const previous = await theme.getAttribute("aria-pressed");
      await theme.press("Enter");
      await page.locator(`header button[aria-pressed="${previous !== "true"}"]`).waitFor();
      await theme.press("Enter");
      const slides = page.locator(".home-project-track");
      await slides.press("ArrowRight");
      await slides.locator('[role="group"]').nth(1).locator("a[tabindex='0']").first().waitFor();
      const accordion = page.locator("#projects article:visible button").first();
      await accordion.press("Space");
      assert.equal(await accordion.getAttribute("aria-expanded"), "false");
      await accordion.press("Enter");
      assert.equal(await accordion.getAttribute("aria-expanded"), "true");

      await visit("/projects?filter=design");
      await page.locator('button[aria-pressed=true]').filter({ hasText: /^design$/ }).waitFor();
      const cards = page.locator("main article");
      const checkCategory = async (name) => {
        const titles = await cards.allTextContents();
        assert.ok(titles.length && titles.every((title) => title.startsWith(name)));
      };
      await checkCategory("Design");
      const filter = page.getByRole("button", { name: "개발 프로젝트 보기" });
      await filter.press("Enter");
      assert.equal(new URL(page.url()).searchParams.get("filter"), "dev");
      await checkCategory("Dev");
      await page.getByRole("button", { name: "다음 대표 프로젝트" }).click();
      await page.locator('[aria-label="대표 프로젝트 선택"] button:nth-child(2)[aria-current=true]').waitFor();

      await visit("/projects/project/udidura");
      const tabs = page.getByRole("tab");
      for (const [key, index] of [["End", 1], ["Home", 0], ["ArrowRight", 1], ["ArrowLeft", 0]]) {
        await page.getByRole("tab", { selected: true }).press(key);
        assert.ok(await tabs.nth(index).evaluate((tab) =>
          document.activeElement === tab && tab.getAttribute("aria-selected") === "true" &&
          document.getElementById(tab.getAttribute("aria-controls"))?.getAttribute("aria-labelledby") === tab.id));
      }
      await page.goBack();
      await page.locator('button[aria-pressed=true]').filter({ hasText: /^dev$/ }).waitFor();
    });
  }
});
