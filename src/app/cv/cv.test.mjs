import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomInt } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { chromium } from "playwright";
import { verifyCvPassword } from "../../lib/cv-auth.ts";

const password = String(randomInt(100000, 1000000));
const nodeEnv = process.env.NODE_ENV;

test("password validation fails closed", () => {
  const previousPassword = process.env.CV_PASSWORD;
  try {
    process.env.NODE_ENV = "test";
    delete process.env.CV_PASSWORD;
    assert.equal(verifyCvPassword("anything"), false);
    process.env.CV_PASSWORD = "short";
    assert.equal(verifyCvPassword("short"), false);
    process.env.CV_PASSWORD = "654321";
    assert.equal(verifyCvPassword("incorrect"), false);
    assert.equal(verifyCvPassword("123456"), false);
    assert.equal(verifyCvPassword("65432"), false);
    assert.equal(verifyCvPassword("6543210"), false);
    assert.equal(verifyCvPassword("65432a"), false);
    assert.equal(verifyCvPassword(process.env.CV_PASSWORD), true);
    process.env.CV_PASSWORD = "abcdef";
    assert.equal(verifyCvPassword("abcdef"), false);
    process.env.CV_PASSWORD = "654321";
    process.env.NODE_ENV = "production";
    assert.equal(verifyCvPassword("654321"), false);
  } finally {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
    if (previousPassword === undefined) delete process.env.CV_PASSWORD;
    else process.env.CV_PASSWORD = previousPassword;
  }
});

// The child gets only public source files and synthetic CV data. Do not load .env.local.
async function startFixture(t, photo) {
  const dir = await mkdtemp(path.join(process.cwd(), ".cv-test-"));
  let server;
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, "close");
      server.kill();
      await stopped;
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  for (const file of ["src", "tsconfig.json", "next.config.ts", "postcss.config.mjs", "package.json"]) {
    await cp(file, path.join(dir, file), { recursive: true });
  }

  const cv = path.join(dir, "private/cv");
  await mkdir(cv, { recursive: true });
  await writeFile(path.join(cv, "profile.jpg"), photo);
  await writeFile(path.join(cv, "resume.md"), [
    "# Private fixture", "## Projects",
    "[Alpha](/projects/project/alpha)", "[Beta](/projects/project/beta)",
    "", "```js", "const fixture = 42;", "```",
  ].join("\n"));

  for (const slug of ["with-criteria", "without-criteria"]) {
    const data = {
      title: slug, slug, pinned: true, period: "2025.01.01", tech: ["TS"],
      resume: {
        title: slug, context: "Demo", team: "Team", service: "Demo",
        logo: "/sample.svg", tech: ["TS"], highlights: ["Demo"],
        infrastructureCriteria: slug === "with-criteria" ? "Fixture capacity" : undefined,
      },
    };
    await writeFile(path.join(dir, "src/content/portfolio/project", slug + ".mdx"),
      `---\n${JSON.stringify(data)}\n---\nDemo`);
  }

  const next = createRequire(import.meta.url).resolve("next/dist/bin/next");
  server = spawn(process.execPath, [next, "dev", "-H", "127.0.0.1", "-p", "0"], {
    cwd: dir, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, NODE_ENV: "development", CV_PASSWORD: password, NEXT_TELEMETRY_DISABLED: "1" },
  });
  const lines = createInterface({ input: server.stdout });
  const timer = setTimeout(() => server.kill(), 60000);
  try {
    for await (const line of lines) {
      const origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (origin) return origin;
    }
    throw new Error("Local Next.js fixture failed to start");
  } finally {
    clearTimeout(timer);
    server.stdout.resume();
  }
}

test("private CV access and optional project fields in an isolated development server", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const photo = await page.screenshot({ type: "jpeg", clip: { x: 0, y: 0, width: 2, height: 2 } });
  const origin = await startFixture(t, photo);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const local = (url, options) => fetch(origin + url, { ...options, redirect: "manual" });

  await t.test("optional criteria appear only on the project that provides them", async () => {
    const html = await (await local("/")).text();
    const articles = html.match(/<article\b[^>]*>[\s\S]*?<\/article>/g) ?? [];
    const find = (slug) => articles.find((article) => article.includes(`aria-label="${slug}"`));
    assert.ok(find("with-criteria")?.includes("인프라 설계 기준"));
    assert.ok(find("with-criteria")?.includes("Fixture capacity"));
    assert.ok(find("without-criteria"));
    assert.doesNotMatch(find("without-criteria"), /인프라 설계 기준|Fixture capacity/);
  });

  await t.test("every visit requires a password, even with a legacy cookie", async () => {
    const expires = String(Date.now() + 8 * 60 * 60 * 1000);
    const signature = createHmac("sha256", password).update(`cv-session:${expires}`).digest("hex");
    const legacyCookie = `cv-session=${expires}.${signature}`;

    async function assertLockedResponse(response) {
      assert.equal(response.status, 200);
      assert.match(response.headers.get("cache-control"), /no-store/);
      assert.match(response.headers.get("x-robots-tag"), /noindex/);
      assert.equal(response.headers.get("www-authenticate"), null);
      const content = await response.text();
      assert.ok(!/Private fixture|data:image\/jpeg;base64/.test(content), "GET must never return CV content");
    }

    async function assertLocked() {
      const headers = {
        RSC: "1",
        Cookie: legacyCookie,
        "x-middleware-subrequest": "middleware:middleware:middleware:middleware:middleware",
      };
      for (const url of ["/cv", "/cv?_rsc=private-check"]) {
        await assertLockedResponse(await local(url));
        await assertLockedResponse(await local(url, { headers: { Cookie: legacyCookie } }));

        // Next.js 16 corrects missing or stale RSC cache keys before rendering.
        const redirect = await local(url, { headers });
        assert.equal(redirect.status, 307);
        assert.equal(await redirect.text(), "");
        const target = new URL(redirect.headers.get("location"), origin);
        assert.equal(target.origin, origin);
        assert.equal(target.pathname, "/cv");
        assert.ok(target.searchParams.has("_rsc"));
        const payload = await local(target.pathname + target.search, { headers });
        assert.match(payload.headers.get("content-type"), /text\/x-component/);
        await assertLockedResponse(payload);
      }
    }

    await assertLocked();
    const loginHtml = await (await local("/cv")).text();
    assert.match(loginHtml, /type="password"/);
    assert.match(loginHtml, /inputMode="numeric"/);
    assert.match(loginHtml, /minLength="6"/);
    assert.match(loginHtml, /maxLength="6"/);
    await page.goto(origin + "/cv");
    await page.locator("header button[aria-pressed]").first().waitFor();
    const input = page.locator('input[type="password"]');
    const dots = page.locator("[data-filled=true]");
    assert.equal(await input.evaluate((node) => node.autofocus), true);
    assert.equal(await page.locator("[data-filled]").count(), 6);
    for (const [typed, expected] of [["1", "1"], ["123", "123"], ["12", "12"], ["12a34", "1234"], ["", ""], ["12345", "12345"]]) {
      await input.fill(typed);
      assert.equal(await input.inputValue(), expected);
      assert.equal(await dots.count(), expected.length);
    }

    // Pause the first submission so the pending and duplicate-submit states are observable.
    let submissions = 0;
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    await page.route(origin + "/cv", async (route) => {
      if (route.request().method() === "POST") {
        submissions++;
        await pending;
      }
      await route.continue();
    });
    const nextRequest = page.waitForRequest((req) => req.method() === "POST" && !!req.headers()["next-action"]);
    await input.fill(password === "111111" ? "222222" : "111111");
    const request = await nextRequest;
    try {
      await page.locator("#cv-password[readonly]").waitFor({ timeout: 3000 });
      assert.equal(await input.isEditable(), false);
      assert.equal(await dots.count(), 6);
      await input.press("Enter");
    } finally {
      release();
    }
    await page.locator("#cv-login-error").waitFor();
    assert.equal(submissions, 1);
    assert.equal(await input.inputValue(), "");
    assert.equal(await input.isEditable(), true);
    assert.equal(await dots.count(), 0);
    const actionId = request.headers()["next-action"];
    const submit = (value, requestOrigin = origin) => local("/cv", {
      method: "POST",
      headers: { Origin: requestOrigin, "Next-Action": actionId, "Content-Type": "application/json", Cookie: legacyCookie },
      body: JSON.stringify([value]),
      redirect: "manual",
    });

    for (const value of ["incorrect", null, { password }, ""]) {
      const response = await submit(value);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("set-cookie"), null);
      const content = await response.text();
      assert.ok(!content.includes("Private fixture"), "Even an old valid cookie cannot bypass password validation");
    }
    const crossOrigin = await submit(password, "https://untrusted.example");
    assert.ok(crossOrigin.status >= 400);
    assert.equal(crossOrigin.headers.get("set-cookie"), null);

    const response = await submit(password);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const content = await response.text();
    assert.ok(content.includes("Private fixture"));
    assert.ok(content.includes("data:image/jpeg;base64," + photo.toString("base64")));
    await input.fill(password);
    const links = page.locator("article a");
    await links.first().waitFor();
    assert.deepEqual(await links.evaluateAll((items) => items.map((a) => a.pathname).sort()),
      ["/projects/project/alpha", "/projects/project/beta"]);
    await page.evaluate(() => {
      navigator.clipboard.writeText = async (text) => { window.copied = text; };
    });
    await page.getByRole("button", { name: "코드 복사" }).click();
    await page.getByRole("button", { name: "복사됨!" }).waitFor();
    assert.equal(await page.evaluate(() => window.copied.trim()), "const fixture = 42;");

    const print = page.getByRole("button", { name: "인쇄" });
    await print.waitFor();
    await page.emulateMedia({ media: "print" });
    assert.equal(await print.isVisible(), false);
    assert.ok(await page.getByRole("article").isVisible());
    await page.emulateMedia({ media: "screen" });
    await page.reload();
    await input.waitFor();
    await assertLocked();

    for (const url of ["/cv/photo", "/cv.md", "/cv-photo.jpg", "/private/cv/resume.md", "/private/cv/profile.jpg"]) {
      assert.equal((await local(url, { headers: { Cookie: legacyCookie } })).status, 404, url);
    }
  });
});
