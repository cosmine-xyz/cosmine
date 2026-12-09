import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PAGES, structuredData } from "../app/seo.js";
import { normalizeSiteUrl, isPublicHost, renderSeo, robots, sitemap } from "../server/seo.js";

const html = fs.readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
const origin = "https://cosmine.example";

test("all seven public pages have unique Cosmine titles and descriptions", () => {
  assert.equal(Object.keys(PAGES).length, 7);
  assert.equal(new Set(Object.values(PAGES).map(p => p.title)).size, 7);
  assert.equal(new Set(Object.values(PAGES).map(p => p.description)).size, 7);
  for (const page of Object.values(PAGES)) {
    assert.match(page.title, /Cosmine/);
    assert(page.title.length <= 65);
    assert(page.description.length >= 130 && page.description.length <= 175);
  }
});
test("metadata is rendered on the server with canonical and absolute social image URLs", () => {
  for (const path of Object.keys(PAGES)) {
    const output = renderSeo(html, path, origin, true);
    assert.equal((output.match(/<title>/g) || []).length, 1);
    assert.equal((output.match(/name="description"/g) || []).length, 1);
    assert(output.includes(`href="${origin + path}"`));
    assert(output.includes(`property="og:url" content="${origin + path}"`));
    assert(output.includes(`property="og:image" content="${origin}/assets/cosmine-social.jpg"`));
    assert(output.includes('content="index, follow, max-image-preview:large'));
    assert(!/localhost|127\.0\.0\.1|yourdomain|TODO/i.test(output));
    const schema = JSON.parse(output.match(/id="cosmine-schema" type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    assert.equal(schema["@context"], "https://schema.org");
    assert.equal(schema["@graph"][2].url, origin + path);
  }
});
test("unconfigured preview is not indexed and never invents canonical URLs", () => {
  const output = renderSeo(html, "/");
  assert.match(output, /content="noindex, nofollow"/);
  assert(!output.includes('rel="canonical"'));
  assert(!output.includes('property="og:image"'));
  assert.equal(sitemap(""), null);
  assert.equal(robots("", false), "User-agent: *\nDisallow: /\n");
});
test("only the configured custom domain is indexable", () => {
  assert.equal(isPublicHost({ headers: { host: "cosmine.example" } }, origin), true);
  assert.equal(isPublicHost({ headers: { host: "preview.invalid" } }, origin), false);
  assert.equal(isPublicHost({ headers: { host: "cosmine.example" } }, ""), false);
});
test("site URL validation rejects local domains, credentials, paths and insecure origins", () => {
  assert.equal(normalizeSiteUrl(origin + "/"), origin);
  assert.equal(normalizeSiteUrl(""), "");
  for (const bad of ["http://cosmine.example", "https://localhost", "https://dev.local",
    "https://cosmine.example/docs", "https://user:pass@cosmine.example", "https://cosmine.example/?x=1"]) {
    assert.throws(() => normalizeSiteUrl(bad));
  }
});
test("sitemap lists only real public routes and robots advertises it", () => {
  const xml = sitemap(origin);
  assert.equal((xml.match(/<loc>/g) || []).length, 7);
  for (const path of Object.keys(PAGES)) assert(xml.includes(`<loc>${origin + path}</loc>`));
  assert(!xml.includes("#"));
  assert.match(robots(origin, true), /Disallow: \/api\//);
  assert(robots(origin, true).includes(`Sitemap: ${origin}/sitemap.xml`));
});
test("manifest uses Cosmine branding and all icon files exist", () => {
  const app = new URL("../app/", import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL("site.webmanifest", app), "utf8"));
  assert.equal(manifest.name, "Cosmine");
  assert.equal(manifest.lang, "en");
  for (const icon of manifest.icons) assert(fs.existsSync(new URL(icon.src.slice(1), app)));
  assert(fs.existsSync(new URL("favicon.ico", app)));
  assert(fs.existsSync(new URL("apple-touch-icon.png", app)));
});
test("structured data avoids invented prices, reviews, accounts or deployment claims", () => {
  const data = JSON.stringify(structuredData("/", origin));
  assert(!/aggregateRating|offers|twitter\.com/i.test(data));
  assert.deepEqual(structuredData("/", origin)["@graph"][0].sameAs, ["https://x.com/cosmine_xyz"]);
});
test("official X account is linked accessibly and included in social metadata", () => {
  assert.match(html, /href="https:\/\/x\.com\/cosmine_xyz" target="_blank" rel="noopener noreferrer" aria-label="Cosmine on X/);
  const output = renderSeo(html, "/", origin, true);
  assert(output.includes('<meta name="twitter:site" content="@cosmine_xyz">'));
});
