import { PAGES, pageFor, structuredData } from "../app/seo.js";

const escape = (value) => String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

export function normalizeSiteUrl(value = "") {
  if (!value) return "";
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      url.pathname !== "/" || url.search || url.hash ||
      /(^|\.)(localhost|127\.0\.0\.1|local|internal)$/i.test(url.hostname)) {
    throw new Error("PUBLIC_SITE_URL must be an HTTPS custom-domain origin without a path.");
  }
  return url.origin;
}

export function isPublicHost(req, siteUrl) {
  if (!siteUrl) return false;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
  return host === new URL(siteUrl).host.toLowerCase();
}

export function renderSeo(html, pathname, siteUrl = "", indexable = false) {
  const page = pageFor(pathname);
  const entries = [
    `<title>${escape(page.title)}</title>`,
    `<meta name="description" content="${escape(page.description)}">`,
    '<meta name="application-name" content="Cosmine">',
    '<meta name="apple-mobile-web-app-title" content="Cosmine">',
    '<meta name="author" content="Cosmine">',
    '<meta name="theme-color" content="#efefec">',
    '<meta name="color-scheme" content="light dark">',
    `<meta name="robots" content="${indexable ? "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" : "noindex, nofollow"}">`,
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Cosmine">',
    '<meta property="og:locale" content="en_US">',
    `<meta property="og:title" content="${escape(page.title)}">`,
    `<meta property="og:description" content="${escape(page.description)}">`,
    '<meta property="og:image:type" content="image/jpeg">',
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta property="og:image:alt" content="Cosmine — asteroid mining on Elysium, featuring the multicolor COSM orb logo.">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:site" content="@cosmine_xyz">',
    `<meta name="twitter:title" content="${escape(page.title)}">`,
    `<meta name="twitter:description" content="${escape(page.description)}">`,
    '<meta name="twitter:image:alt" content="Cosmine — asteroid mining on Elysium.">',
  ];
  if (siteUrl) entries.push(
    `<link rel="canonical" href="${escape(siteUrl + pathname)}">`,
    `<meta property="og:url" content="${escape(siteUrl + pathname)}">`,
    `<meta property="og:image" content="${escape(siteUrl + "/assets/cosmine-social.jpg")}">`,
    `<meta property="og:image:secure_url" content="${escape(siteUrl + "/assets/cosmine-social.jpg")}">`,
    `<meta name="twitter:image" content="${escape(siteUrl + "/assets/cosmine-social.jpg")}">`,
  );
  const schema = JSON.stringify(structuredData(pathname, siteUrl)).replace(/</g, "\\u003c");
  entries.push(`<script id="cosmine-schema" type="application/ld+json">${schema}</script>`);
  return html
    .replace('lang="en"', `lang="en"${siteUrl ? ` data-site-url="${escape(siteUrl)}"` : ""}`)
    .replace(/<!-- cosmine:seo:start -->[\s\S]*?<!-- cosmine:seo:end -->/, entries.join("\n"));
}

export function robots(siteUrl, indexable) {
  return indexable
    ? `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${siteUrl}/sitemap.xml\n`
    : "User-agent: *\nDisallow: /\n";
}

export function sitemap(siteUrl) {
  if (!siteUrl) return null;
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    Object.keys(PAGES).map(path => `  <url><loc>${escape(siteUrl + path)}</loc></url>`).join("\n") +
    "\n</urlset>\n";
}
