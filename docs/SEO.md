# Cosmine Public Identity & SEO

The website uses the Cosmine orb mark for its brand image, multi-size favicon, Apple touch icon, Android icons, and social sharing card.

## Public Routes

`/`, `/belt`, `/observatory`, `/refinery`, `/cosm`, and `/docs` are served as HTML with unique titles and descriptions. The server injects Open Graph, Twitter Card, and JSON-LD metadata before client JavaScript executes.

## Official Domain

Set `PUBLIC_SITE_URL=https://cosmine.xyz` in the server environment to enable canonical URLs, social image URLs, structured data, and `/sitemap.xml`.

When `PUBLIC_SITE_URL` is unset, or when the request host does not match the configured public domain, the server responds with `X-Robots-Tag: noindex, nofollow`, serves a restrictive `robots.txt`, and withholds `/sitemap.xml`.

## Verification

Run the automated SEO test suite:

```bash
node --test tests/seo.test.js
```
