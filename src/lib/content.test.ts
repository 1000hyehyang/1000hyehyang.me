import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { renderMarkdown } from "./markdown/renderMarkdown";
import { readPortfolio } from "./portfolio-documents";
import { serializeJsonLd } from "./seo";

function fixture(t: TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), "portfolio-content-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(path.join(directory, "project"));
  return {
    write(fields: Record<string, unknown>, file = "sample.mdx") {
      const data = { title: "Sample", period: "2024.02.29", slug: "sample", tech: [], ...fields };
      writeFileSync(path.join(directory, "project", file), `---\n${JSON.stringify(data)}\n---\nBody`);
    },
    read: () => readPortfolio(directory),
  };
}

test("portfolio accepts local and versioned Blob images, HTTPS links and empty options", (t) => {
  const { write, read } = fixture(t);
  const images = ["/icons/test.svg", "https://eaalkymxyfskjojh.public.blob.vercel-storage.com/portfolio/img.png?v=1"];
  write({ images, siteUrl: "", githubUrl: "https://github.com/example" });
  const { projects, documents } = read();
  assert.deepEqual(projects[0].images, images);
  assert.equal(projects[0].siteUrl, undefined);
  assert.equal(documents.get("sample")?.content, "Body");
  write({}, "other.mdx");
  assert.throws(read, /중복.*slug/);
});

test("invalid metadata identifies the file and field without disclosing the value", (t) => {
  const { write, read } = fixture(t);
  for (const [field, value] of [
    ["slug", "../bad"], ["period", "2025.02.29"], ["period", "2025.01.02 - 2025.01.01"],
    ["resume", { title: "incomplete" }], ["myRole", {}], ["category", "hackathon"],
    ["images", ["//example.org/img"]], ["images", ["https://example.org/img"]],
    ["siteUrl", "javascript:void(0)"], ["githubUrl", "https://user:secret@example.org"],
  ] as const) {
    write({ [field]: value });
    assert.throws(read, (error: Error) =>
      error.message.endsWith(`sample.mdx (${field})`) && !error.message.includes("secret"));
  }
});

test("Markdown drops raw markup and unsafe links but retains fenced code and copy controls", async () => {
  const html = await renderMarkdown([
    "<script>untrusted()</script>", "", "[bad](javascript:void%280%29)", "",
    "[safe](https://example.org)", "", "```js", "const answer = 42;", "```",
  ].join("\n"));
  assert.doesNotMatch(html, /<script|javascript:/i);
  assert.match(html, /href="https:\/\/example.org"/);
  assert.match(html, /hljs-keyword/);
  assert.match(html, /copy-code-button/);
});

test("JSON-LD cannot close the surrounding script and preserves the input", () => {
  const data = { title: "</script><p>sample</p>" };
  const json = serializeJsonLd(data);
  assert.ok(!json.includes("<"));
  assert.deepEqual(JSON.parse(json), data);
});
