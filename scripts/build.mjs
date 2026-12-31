import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";

const root = process.cwd();
const dist = path.join(root, "dist");

// Canonical domain is apex (no www) — matches CF Pages server behaviour
const siteUrl = (process.env.VITE_SITE_URL || "https://ixia.online").replace(/\/$/, "");

// ── LOCALES ───────────────────────────────────────────────
const dict = {
  fr: JSON.parse(fs.readFileSync(path.join(root, "i18n/fr.json"), "utf8")),
  ru: JSON.parse(fs.readFileSync(path.join(root, "i18n/ru.json"), "utf8")),
};
const LOCALES = [
  { code: "en", dir: "",   ogLocale: "en_US", label: "English" },
  { code: "fr", dir: "fr", ogLocale: "fr_FR", label: "Français" },
  { code: "ru", dir: "ru", ogLocale: "ru_RU", label: "Русский" },
];

// one flexible-whitespace regex per language (keys longest-first for greedy priority)
const escapeRe = (k) =>
  k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
const buildRe = (d) =>
  new RegExp(
    Object.keys(d).sort((a, b) => b.length - a.length).map(escapeRe).join("|"),
    "g"
  );
// tail 07.12: a key that starts/ends with a letter or digit counts only as a whole word, so short keys
// ("no", "The", "Work") do not fire inside other words ("know", "Theory", "Workflow"). Checked in the
// replacer: lookbehinds inside the 1900-key alternation make the regex scan ~100x slower.
const WORD = /[\p{L}\p{N}]/u;
const wholeWord = (str, off, m) =>
  !(WORD.test(m[0]) && off > 0 && WORD.test(str[off - 1])) &&
  !(WORD.test(m[m.length - 1]) && off + m.length < str.length && WORD.test(str[off + m.length]));
const transRe = { fr: buildRe(dict.fr), ru: buildRe(dict.ru) };
// tail 07.12: page-scoped entries (i18n/<lang>.pages.json, { "<page>": { "<EN>": "<translation>" } }) for
// articles whose fragments are short or context-bound ("The", "no", "Work"): they apply on that page only,
// in the same single pass as the shared dictionary (one merged regex per page).
const pageDict = {
  fr: JSON.parse(fs.readFileSync(path.join(root, "i18n/fr.pages.json"), "utf8")),
  ru: JSON.parse(fs.readFileSync(path.join(root, "i18n/ru.pages.json"), "utf8")),
};
// No cache: each page is translated once per locale, and keeping every compiled page regex alive overflows V8's
// fixed code range ("heap out of memory" at ~530 MB) once enough pages have their own dictionary.
function transFor(code, page) {
  const own = pageDict[code]?.[page];
  if (!own) return { d: dict[code], re: transRe[code] };
  const d = { ...dict[code], ...own };
  return { d, re: buildRe(d) };
}

// Per-page FR/RU <title> + meta description where the dictionary translation of the
// EN text is too long for search results (title 30-60, description 70-160 chars) or
// only partly translated. Shape: { "page": { "fr": { "title", "description" }, "ru": {...} } }
const seoMeta = JSON.parse(fs.readFileSync(path.join(root, "i18n/seo.json"), "utf8"));

// Promo → platform access links
const APP_URL = process.env.IXIA_APP_URL || 'https://app.ixia.online';
const APP_LABELS = {
  en: { login: 'Log in', trial: 'Start free trial' },
  fr: { login: 'Connexion', trial: 'Essai gratuit' },
  ru: { login: 'Войти', trial: 'Бесплатный триал' },
};

const htmlPages = [
  "", "services", "sectors", "audit", "contact", "privacy", "thank-you",
  "pricing", "product", "results", "how-it-works", "faq",
  "compare",
  "compare/ai-intake-vs-hiring-receptionist",
  "compare/ai-intake-vs-crm-alone",
  "compare/ai-intake-vs-generic-chatbot",
  "compare/ai-intake-vs-diy-automation",
  "compare/ai-intake-vs-answering-service",
  "for", "for/law-firms", "for/medical-clinics",
  "for/immigration-consultants", "for/local-service-businesses",
  "blog",
  "blog/why-service-businesses-lose-leads-before-first-contact",
  "blog/speed-to-lead-response-time-for-service-businesses",
  "blog/ai-intake-systems-for-law-firms",
  "blog/how-to-fix-your-intake-chain-in-two-weeks",
  "blog/ai-receptionist-for-law-firms-canada",
  "blog/answering-service-vs-missed-call-text-back",
  "blog/casl-rules-for-automated-lead-follow-up",
  "pricing/ai-receptionist-cost-canada",
  "about",
  "news/amazon-connect-ai-agent-traces-chat",
  "news/south-korea-guideline-ai-agents-calling-front-desk",
  "news/amazon-connect-answering-machine-detection-callbacks",
  "news/amazon-connect-email-information-extraction-intake",
  "news/amazon-connect-ai-case-assistance-prefill",
  "news/microsoft-contact-center-intelligence-handover",
  "news",
  "news/google-gemini-call-for-me-ai-calls-businesses",
  "news/immigration-levels-plan-2027-2029-consultant-intake",
  "news/ai-chatbot-disclosure-canada-privacy-commissioner",
];

// Pages published in English only (no FR/RU dictionary yet): built only at the EN path,
// hreflang en + x-default only, left out of the FR/RU sitemap, and FR/RU pages link to them at the EN URL.
// tail 07.12: the nine pages that were here (compare ×2, blog ×2, news ×5) got FR/RU dictionary entries,
// so every page now ships in three languages with a full hreflang set (muginai I18N_MISSING_HREFLANG).
// news-weekly-1207: the 07.12 news ships in English first; FR/RU follow with their dictionary entries.
// news-wk1215-3: the 15.12 news ships in English only, like the 07.12 one.
const enOnlyPages = new Set(["news/south-korea-guideline-ai-agents-calling-front-desk", "news/amazon-connect-ai-agent-traces-chat", "news/amazon-connect-answering-machine-detection-callbacks", "news/amazon-connect-email-information-extraction-intake", "news/amazon-connect-ai-case-assistance-prefill"]);
const localesFor = (page) => enOnlyPages.has(page) ? [LOCALES[0]] : LOCALES;

// Font preloads + og defaults injected into every <head>
// 29.11 PSI: Bricolage (77 KB, headings) is no longer preloaded: the preload took bandwidth from the first-screen photo (LCP); headings swap from the metric-matched fallback
const headInject = `  <link rel="preload" href="/assets/fonts/archivo-normal.woff2" as="font" type="font/woff2" crossorigin>
  <meta name="theme-color" content="#e8ebef">
  <meta property="og:image" content="${siteUrl}/assets/og.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:image" content="${siteUrl}/assets/og.png">
`;

// A page with its own og:image (news covers) keeps it: drop the default og.png lines
// and point twitter:image at the page's cover, so there is one og:image per page.
function headInjectFor(html) {
  const own = (html.match(/<meta property="og:image" content="([^"]+)"/i) || [])[1];
  if (!own) return headInject;
  return headInject
    .split("\n")
    .filter((l) => !/property="og:image(:width|:height)?"/.test(l))
    .map((l) => l.replace(`${siteUrl}/assets/og.png`, own))
    .join("\n");
}

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

for (const page of htmlPages) {
  const src = path.join(root, page, "index.html");
  if (!fs.existsSync(src)) continue;
  const raw = fs.readFileSync(src, "utf8");
  for (const loc of localesFor(page)) {
    const out = addPageSchema(withByline(renderPage(raw, page, loc), loc, page), page, loc);
    const dstDir = path.join(dist, loc.dir, page);
    fs.mkdirSync(dstDir, { recursive: true });
    fs.writeFileSync(path.join(dstDir, "index.html"), out);
  }
}

copyDir("public", dist);
write404();
writeRobots();
writeSitemap();
finishAssets();
applyCsp(dist);

console.log(`Built IXIA Online (en/fr/ru) into ${dist}`);

// CSP 27.12: strict script policy for every page, sent as a response header from dist/_headers.
// Hashes are computed from the built pages, so an edited inline snippet never gets blocked.
// Trusted Types: the first script in <head> registers the 'default' policy, which lets the existing
// DOM writes (ours, GA4, Clarity) pass through; script sources stay limited by script-src.
// The ixp-fresh link block is added at the Cloudflare edge (Worker indexos-push): plain HTML with
// style attributes, so style-src is deliberately left unrestricted.
// CSP_MODE=report sends Content-Security-Policy-Report-Only (for a closed preview copy).
// Rollback: remove the applyCsp(dist) call and redeploy.
function applyCsp(dir) {
  const TT = "<script>if(window.trustedTypes&&trustedTypes.createPolicy){try{trustedTypes.createPolicy('default',{createHTML:function(s){return s},createScript:function(s){return s},createScriptURL:function(s){return s}})}catch(e){}}</script>";
  const hashes = new Set();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!e.name.endsWith(".html")) continue;
      let html = fs.readFileSync(abs, "utf8");
      if (/<meta charset[^>]*>/i.test(html)) html = html.replace(/<meta charset[^>]*>/i, (m) => `${m}\n    ${TT}`);
      else html = html.replace(/<head[^>]*>/i, (m) => `${m}${TT}`);
      if (!html.includes(TT) && /<script/i.test(html)) throw new Error(`CSP: no <head> for Trusted Types in ${abs}`);
      for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
        const attrs = m[1] || "";
        if (/\ssrc=/i.test(attrs) || /type="application\/ld\+json"/i.test(attrs)) continue;
        hashes.add(`'sha256-${crypto.createHash("sha256").update(m[2]).digest("base64")}'`);
      }
      fs.writeFileSync(abs, html);
    }
  };
  walk(dir);
  const policy = [
    "upgrade-insecure-requests",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
    "form-action 'self'",
    ["script-src 'self'", ...[...hashes].sort(), "https://www.googletagmanager.com", "https://static.cloudflareinsights.com", "https://www.clarity.ms", "https://scripts.clarity.ms"].join(" "),
    "require-trusted-types-for 'script'",
  ].join("; ");
  const name = process.env.CSP_MODE === "report" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
  const line = `  ${name}: ${policy}`;
  // Cloudflare Pages drops _headers lines over 2000 characters
  if (line.length > 2000) throw new Error(`CSP header line is ${line.length} chars (limit 2000)`);
  const file = path.join(dir, "_headers");
  const headers = fs.readFileSync(file, "utf8");
  if (!/^\/\*$/m.test(headers)) throw new Error("CSP: no /* block in _headers");
  fs.writeFileSync(file, headers.replace(/^\/\*$/m, () => `/*\n${line}`));
  console.log(`CSP: ${hashes.size} inline script hashes, header line ${line.length} chars`);
}

// own100 05.12: an article names its author in the JSON-LD (Organization "IXIA Online"); the page now shows
// the same author under the H1, in the page language. Pages without Article/BlogPosting/NewsArticle are untouched.
function withByline(html, loc, page = "") {
  if (!String(page).includes("/")) return html; // section listings (/news/, /blog/) are not articles
  const BYLINE_WORD = { en: "By", fr: "Par", ru: "Автор:" };
  if (/class="byline"/.test(html)) return html;
  const isArticle = /"@type":\s*"(BlogPosting|Article|NewsArticle)"/.test(html);
  // comparison pages are long reads by the same team; their markup names no author, the site does
  if (!isArticle && !String(page).startsWith("compare/")) return html;
  const name = (html.match(/"author":\s*\{[^}]*"name":\s*"([^"]+)"/) || [])[1] || "IXIA Online";
  if (html.indexOf("</h1>") < 0) return html;
  const lang = (loc && (loc.lang || loc.code || loc.dir)) || "en";
  const word = BYLINE_WORD[String(lang).slice(0, 2)] || BYLINE_WORD.en;
  // own100 05.12 (2nd wave): visible update date = last git change of the page source (same as sitemap lastmod)
  const iso = pageLastmod(page);
  const day = String(iso).slice(0, 10);
  const UPD = { en: "Updated", fr: "Mis à jour le", ru: "Обновлено" };
  const fmt = new Date(day + "T12:00:00Z").toLocaleDateString({ en: "en-CA", fr: "fr-CA", ru: "ru-RU" }[String(lang).slice(0, 2)] || "en-CA", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
  const when = `${UPD[String(lang).slice(0, 2)] || UPD.en} <time datetime="${day}">${fmt}</time>`;
  const line = `<p class="byline" style="font-size:0.875rem; color:var(--text-muted); margin-top:8px;">${word} <span class="author">${name}</span> · ${when}</p>`;
  const PREF = { en: "Add IXIA Online to your preferred sources on Google", fr: "Ajouter IXIA Online à vos sources préférées sur Google", ru: "Добавить IXIA Online в предпочтительные источники Google" };
  // the immigration plan note is inside the 18.12 measurement until 19.01.2027
  const pref = String(page).startsWith("news/") && !String(page).includes("immigration-levels-plan")
    ? `<p class="byline" style="font-size:0.875rem; margin-top:4px;"><a class="inline-link" href="https://www.google.com/preferences/source?q=ixia.online" rel="noopener">${PREF[String(lang).slice(0, 2)] || PREF.en}</a></p>` : "";
  if (isArticle && !/"dateModified"/.test(html))
    html = html.replace(/("datePublished":\s*"[^"]+")/, `$1, "dateModified": "${iso}"`);
  const i = html.indexOf("</h1>");
  return html.slice(0, i + 5) + line + pref + html.slice(i + 5);
}

// ── RENDER ────────────────────────────────────────────────
function pagePath(page) { return page ? `/${page}/` : "/"; }
function localeUrl(loc, page) { return `${siteUrl}${loc.dir ? "/" + loc.dir : ""}${pagePath(page)}`; }
function localePath(loc, page) { return `${loc.dir ? "/" + loc.dir : ""}${pagePath(page)}`; }

// gp-1221: money pages carry the same request form as /contact/ (one source, so labels and translations stay equal)
function hasLeadForm(page) { return /^(services|sectors|product|results|how-it-works|pricing|for|compare)($|\/)/.test(page || ""); }
var leadFormCache; // var: renderPage runs at top level before this line
function leadFormBlock() {
  if (leadFormCache == null) {
    const src = fs.readFileSync(path.join(root, "contact/index.html"), "utf8");
    const m = src.match(/<h2 style="margin-bottom:24px;">Send a brief<\/h2>\s*<form data-mail-form>[\s\S]*?<\/form>/);
    if (!m) throw new Error("contact form not found");
    leadFormCache = `      <section class="section-alt lead-block">\n        <div class="shell">\n          <div class="form-wrap contact-box" id="request-form">\n            ${m[0]}\n          </div>\n        </div>\n      </section>\n`;
  }
  return leadFormCache;
}
function injectLeadForm(raw, page) {
  // shagi-1224: the home page carries the same form before the blog block; the first screen links to it (the phone sticky bar hides while a form is in view)
  if (!page && !raw.includes("data-mail-form")) return raw.replace("<!-- BLOG PREVIEW -->", (m) => leadFormBlock() + "      " + m);
  if (!hasLeadForm(page) || raw.includes("data-mail-form")) return raw;
  const i = raw.lastIndexOf("</main>");
  if (i < 0) throw new Error(`no </main> on ${page}`);
  return raw.slice(0, i) + leadFormBlock() + raw.slice(i);
}
function injectHeaderCta(html, page, loc) {
  if (["", "audit", "contact", "thank-you", "404"].includes(page || "")) return html;
  const t = stickyText()[loc.code] || stickyText().en;
  const href = hasLeadForm(page) ? "#request-form" : `${loc.dir ? "/" + loc.dir : ""}/audit/`;
  return html.replace(/(<button class="nav-toggle")/, `<a class="nav-quick" href="${href}">${t.audit}</a>\n        $1`);
}

function renderPage(raw, page, loc) {
  let html = injectLeadForm(raw.replaceAll("https://www.ixia.online", siteUrl), page);

  // gaidy-1224: a page may carry its own <main> for a locale (main.<code>.html). "fr" and "ru" are finished
  // translations and goes in after the dictionary pass; 
  const ownMain = path.join(root, page, `main.${loc.code}.html`);
  let finished = "";
  if (loc.dir && fs.existsSync(ownMain)) {
    const body = fs.readFileSync(ownMain, "utf8");
    finished = body;
    html = html.replace(/<main>[\s\S]*<\/main>/, () => "<main><!--own-main--></main>");
  }
  if (loc.dir) html = translate(html, loc.code, page);
  if (loc.dir) html = localiseLinks(html, loc);
  if (finished) html = html.replace("<main><!--own-main--></main>", () => finished);

  html = html.replace(/<html[^>]*\blang="[^"]*"/i, `<html lang="${loc.code}"`);
  html = applySeoMeta(html, page, loc);

  const selfUrl = localeUrl(loc, page);
  html = html.replace(/<link rel="canonical"[^>]*>/i, `<link rel="canonical" href="${selfUrl}" />`);
  if (/<meta property="og:url"/i.test(html))
    html = html.replace(/<meta property="og:url"[^>]*>/i, `<meta property="og:url" content="${selfUrl}" />`);

  if (!html.includes("bricolage-normal.woff2") && html.includes("</head>"))
    html = html.replace("</head>", headInjectFor(html) + "</head>");
  html = html.replace(/\s*<link[^>]*fonts\.(googleapis|gstatic)\.com[^>]*>/g, "");

  // own100 05.12 (2nd wave): EN-only pages get no hreflang (it would list the page itself only).
  const alts = (localesFor(page).length < 2 ? "" : localesFor(page).map(l =>
    `  <link rel="alternate" hreflang="${l.code}" href="${localeUrl(l, page)}">`
  ).join("\n") +
    `\n  <link rel="alternate" hreflang="x-default" href="${localeUrl(LOCALES[0], page)}">\n`) +
    `  <meta property="og:locale" content="${loc.ogLocale}">\n`;
  html = html.replace("</head>", alts + "</head>");

  html = injectSkipLink(html, loc);
  html = injectLangSwitch(html, page, loc);
  html = injectAgencyCredit(html, loc);
  html = injectHero1112(html, page, loc);
  html = injectHeaderCta(html, page, loc);
  html = deferGtag(html);
  html = consentDefault(html);
  html = injectClarity(html);
  html = deferCfBeacon(html);
  html = nameReadLinks(html);
  html = localiseBreadcrumbs(html, loc);
  html = moreNews(html, page, loc);
  return html;
}

// shagi-1224: GA4 consent default for EEA, UK and Switzerland (the site has no consent banner); must precede gtag('js')
function consentDefault(html) {
  const region = "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB CH".split(" ");
  const call = `gtag('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied',region:${JSON.stringify(region).replace(/"/g, "'")}});`;
  return html.replace(/gtag\('js',\s*new Date\(\)\);/, (m) => call + m);
}

// shagi-1224: Article for comparison pages (their byline already names IXIA Online) and WebPage for privacy
function addPageSchema(html, page, loc) {
  const isCompare = String(page).startsWith("compare/");
  if (!isCompare && page !== "privacy") return html;
  const url = localeUrl(loc, page);
  const clean = (v) => String(v || "").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&#39;|&#x27;|&rsquo;/g, "’").replace(/&quot;/g, "\"").replace(/\s+/g, " ").trim();
  const headline = clean((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1]);
  const description = clean((html.match(/<meta name="description" content="([^"]*)"/) || [])[1]);
  const org = { "@type": "Organization", name: "IXIA Online", url: siteUrl, logo: { "@type": "ImageObject", url: `${siteUrl}/favicon.svg` } };
  let ld;
  if (isCompare) {
    if (/"@type":\s*"(BlogPosting|Article|NewsArticle)"/.test(html)) return html;
    let first = "";
    try { first = execFileSync("git", ["log", "--diff-filter=A", "--format=%cI", "--", `${page}/index.html`], { cwd: root, encoding: "utf8" }).trim().split("\n").pop(); } catch {}
    const image = (html.match(/<meta property="og:image" content="([^"]+)"/) || [])[1] || `${siteUrl}/assets/og.png`;
    ld = { "@context": "https://schema.org", "@type": "Article", headline, description, image: [image], inLanguage: loc.code,
      mainEntityOfPage: url, datePublished: first || pageLastmod(page), dateModified: pageLastmod(page), author: org, publisher: org };
  } else {
    ld = { "@context": "https://schema.org", "@type": "WebPage", "@id": url + "#webpage", url, name: headline, description, inLanguage: loc.code };
  }
  return html.replace("</head>", () => `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>\n</head>`);
}

// all100 05.12: listing buttons «Read →» / «Lire →» / «Читать →» (and «Read comparison →») all had the same text
// for different articles. The card title (the heading right above the button) is added as text hidden from the eye,
// so screen readers and crawlers get "Read: <title>" while the button looks the same.
function nameReadLinks(html) {
  const re = /(<a\b[^>]*>)((?:Read|Lire|Читать)(?: comparison| la comparaison| сравнение)?)(\s*(?:&rarr;|→)<\/a>)/g;
  return html.replace(re, (m, open, word, tail, at) => {
    const before = html.slice(Math.max(0, at - 4000), at);
    const hs = [...before.matchAll(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/g)];
    if (!hs.length) return m;
    const title = hs[hs.length - 1][1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().replace(/[.:]$/, "");
    if (!title) return m;
    return `${open}${word}<span class="sr-only">: ${title}</span>${tail}`;
  });
}

// all100 05.12: FR/RU BreadcrumbList items pointed at the EN pages; they now point at the same-language page
// (EN-only pages keep their EN address).
function localiseBreadcrumbs(html, loc) {
  if (!loc.dir) return html;
  return html.replace(/(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/g, (m, a, body, c) => {
    if (!body.includes("BreadcrumbList")) return m;
    const nb = body.replace(/("item":\s*")https:\/\/ixia\.online(\/[^"]*)"/g, (mm, k, p) => {
      const page = p.replace(/^\/|\/$/g, "");
      if (!htmlPages.includes(page) || enOnlyPages.has(page)) return mm;
      return `${k}${localeUrl(loc, page)}"`;
    });
    return a + nb + c;
  });
}

// all100 05.12: news articles were linked only from /news/; each one now lists the other news at the end.
// tail 07.12: FR/RU copies list the other news with translated titles at their FR/RU addresses.
function HELD_TITLES() { return {
  "Divulgation de l’IA aux clients : l’avis du commissaire fédéral": "Informer les clients de l'IA : l'avis du commissaire fédéral",
  "Amazon Connect now detects voicemail on staff callbacks": "Amazon Connect now detects voicemail on calls staff return by hand",
  "Amazon Connect retrace les réponses de l’agent de clavardage": "Amazon Connect permet de retracer les réponses de l’agent de clavardage",
  "Amazon Connect détecte la messagerie vocale lors des rappels": "Amazon Connect détecte maintenant la messagerie vocale lors des rappels",
  "Amazon Connect lit maintenant les courriels et pièces jointes": "Amazon Connect lit désormais les courriels et pièces jointes des clients",
}; }
function moreNews(html, page, loc = LOCALES[0]) {
  if (!String(page).startsWith("news/") || html.indexOf("</main>") < 0) return html;
  const items = htmlPages.filter((p) => p.startsWith("news/") && p !== page).map((p) => {
    const src = path.join(root, p, "index.html");
    if (!fs.existsSync(src)) return "";
    const h1 = (fs.readFileSync(src, "utf8").match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || "";
    let t = h1.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (loc.dir && t) t = transFor(loc.code, p).d[t] || t;
    // the immigration plan note is inside the 18.12 measurement: its links keep the earlier wording until 19.01.2027
    if (String(page).includes("immigration-levels-plan")) t = HELD_TITLES()[t] || t;
    return t ? `<li><a href="${localePath(enOnlyPages.has(p) ? LOCALES[0] : loc, p)}">${t}</a></li>` : "";
  }).join("");
  if (!items) return html;
  const block = `<section style="padding-top:0"><div class="shell" style="max-width:780px"><h2 style="margin:1.5rem 0 .8rem">${{ en: "More news", fr: "Autres actualités", ru: "Другие новости" }[loc.code] || "More news"}</h2><ul class="list">${items}</ul></div></section>`;
  const i = html.lastIndexOf("</main>");
  return html.slice(0, i) + block + html.slice(i);
}

// ── CLARITY 1127: Microsoft Clarity next to GA4 in <head> ───────────────
// No consent banner on this site -> cookieless forever (Consent API v2 denied).
// clarity.ms/tag is injected on idle after load or on the first scroll/tap/key.
// Placeholder __ID__ = not injected; set the project id to switch it on.
// 29.11 PSI: Cloudflare Web Analytics. Auto-injection is switched off by
// `Cache-Control: no-transform` in public/_headers (CF injected the beacon high in
// the page and PageSpeed counted it before the first paint); the same beacon/token
// loads here after load + idle or on the first interaction, so CF visit stats keep coming.
// "version" in the config makes the beacon post to same-origin /cdn-cgi/rum (without it: cloudflareinsights.com, CORS error).
function deferCfBeacon(html) {
  if (html.includes("cloudflareinsights")) return html;
  const loader = `<script>(function(){var d=false;function l(){if(d)return;d=true;if(document.querySelector('script[data-cf-beacon]'))return;var s=document.createElement('script');s.defer=true;s.src='https://static.cloudflareinsights.com/beacon.min.js';s.setAttribute('data-cf-beacon','{"version":"2024.11.0","token":"50ef65bcc20c4bb29523b1774f5ae308","r":1,"spa":2}');document.body.appendChild(s);}['pointerdown','keydown','touchstart','scroll'].forEach(function(e){addEventListener(e,l,{once:true,passive:true});});function t(){setTimeout(l,2500);}if(document.readyState==='complete')t();else addEventListener('load',t,{once:true});})();</script>`;
  const i = html.lastIndexOf("</body>");
  return i < 0 ? html : html.slice(0, i) + loader + "\n" + html.slice(i);
}

function injectClarity(html) {
  const CLARITY_ID = "zk4pzc5ap8"; // inside the function: renderPage runs at top level before module-level consts
  if (!/^[a-z0-9]{8,12}$/.test(CLARITY_ID) || html.includes("clarity.ms/tag/")) return html;
  const snippet = `<!-- Microsoft Clarity ${CLARITY_ID} (27.11.2026): cookieless (Consent API v2 denied), loads on idle after load or on the first action -->
    <script>(function(){var ID='${CLARITY_ID}';if(window.clarity)return;var q=function(){(q.q=q.q||[]).push(arguments)};window.clarity=q;q('consentv2',{ad_Storage:'denied',analytics_Storage:'denied'});var d=0,ev=['scroll','pointerdown','keydown','touchstart'];function inj(){if(d)return;d=1;ev.forEach(function(e){removeEventListener(e,inj)});var s=document.createElement('script');s.async=true;s.src='https://www.clarity.ms/tag/'+ID;document.head.appendChild(s)}ev.forEach(function(e){addEventListener(e,inj,{once:true,passive:true})});function idle(){window.requestIdleCallback?requestIdleCallback(inj,{timeout:3000}):setTimeout(inj,1500)}if(document.readyState==='complete')idle();else addEventListener('load',idle,{once:true});})();</script>
`;
  return html.replace("</head>", snippet + "</head>");
}

// ── PERF 1120: gtag.js (160 KB) after paint ─────────────────────────────
// The async gtag.js tag is dropped from <head>; the inline config stays (dataLayer queue),
// and gtag.js is loaded on the first interaction or 2 s after load. GA4 G-9N1KCCHE93 is unchanged.
function deferGtag(html) {
  const tag = /\s*<script async src="https:\/\/www\.googletagmanager\.com\/gtag\/js\?id=([A-Z0-9-]+)"><\/script>/;
  const m = html.match(tag);
  if (!m) return html;
  const id = m[1];
  const loader = `<script>(function(){var d=false;function l(){if(d)return;d=true;var s=document.createElement('script');s.async=true;s.src='https://www.googletagmanager.com/gtag/js?id=${id}';document.head.appendChild(s);}['pointerdown','keydown','touchstart','scroll'].forEach(function(e){addEventListener(e,l,{once:true,passive:true});});function t(){setTimeout(l,2000);}if(document.readyState==='complete')t();else addEventListener('load',t,{once:true});})();</script>`;
  html = html.replace(tag, "");
  return html.replace("</body>", loader + "\n</body>");
}

// ── HERO 1112: photo in the first screen + phone request bar ─────────────
// Owner laws 03.11 / 10.11.2026: every hero shows a picture; on phones a request
// button sits at the bottom from the second screen. Assets: public/assets/hero-1112.
function heroAltMap() { return {
  homevan:     { en: "Plumber in a navy work jacket by his open service van, answering a new customer enquiry on his phone in a suburban driveway", fr: "Plombier en veste de travail marine près de sa camionnette ouverte, qui répond au téléphone à une nouvelle demande de client dans une allée de banlieue", ru: "Сантехник в тёмно-синей рабочей куртке у открытого фургона отвечает по телефону на новую заявку клиента у дома в пригороде" },
  home:        { en: "Smartphone on a charging stand with chat bubbles rising from the screen", fr: "Smartphone sur son socle de charge, des bulles de discussion s’élèvent de l’écran", ru: "Смартфон на зарядной подставке, над экраном поднимаются пузыри сообщений" },
  path:        { en: "Two people trace how an enquiry moves through a diagram drawn on an office wall", fr: "Deux personnes suivent le parcours d’une demande sur un schéma dessiné au mur", ru: "Двое разбирают путь заявки по схеме на стене офиса" },
  law:         { en: "Closed client folders on an office desk by a bright window", fr: "Dossiers clients fermés sur un bureau près d’une fenêtre lumineuse", ru: "Закрытые папки клиентов на офисном столе у светлого окна" },
  frontdesk:   { en: "Clinic receptionist takes a patient call and writes a note at the front desk", fr: "Réceptionniste d’une clinique répondant à un appel et prenant des notes à l’accueil", ru: "Администратор клиники принимает звонок пациента и делает пометку на стойке" },
  immigration: { en: "Red maple leaf resting on document folders on an office desk", fr: "Feuille d’érable rouge posée sur des dossiers, sur un bureau", ru: "Красный кленовый лист на папках с документами на офисном столе" },
  local:       { en: "IXIA intake monitor: website form replied, inbox enquiry and missed call leaking, live chat captured", fr: "Moniteur d’accueil IXIA : formulaire traité, demande par courriel et appel manqué en fuite, chat capté", ru: "Монитор заявок IXIA: заявка с сайта отвечена, письмо и пропущенный звонок утекают, чат принят" },
  reading:     { en: "Close-up of a phone screen with blue and orange chat bubbles", fr: "Gros plan d’un écran de téléphone avec des bulles de discussion bleues et orange", ru: "Крупный план экрана телефона с синими и оранжевыми пузырями сообщений" },
}; }
// pages-1214: inner pages with their own photo instead of the shared section art.
// file = public/assets/p1214/<name>-{640,1280,1920}.webp (+ -1200.jpg for schema); pos = object-position
// (x matters for the 4:3 desktop crop, y for the phone strip).
function pagePhotoMap() { return {
  "services": { name: "paralegal-leaves-as-desk-phone-rings", w: 1672, h: 940, pos: "70% 40%",
    en: "Paralegal in her coat leaving a small law firm reception at dusk while the desk phone lights up with an unanswered call",
    fr: "Une assistante juridique en manteau quitte l’accueil d’un petit cabinet au crépuscule pendant que le téléphone du bureau s’allume sur un appel sans réponse",
    ru: "Помощница юриста в пальто уходит из приёмной небольшой фирмы в сумерках, а на телефоне стойки загорается звонок, на который никто не ответит" },
  "sectors": { name: "dental-front-desk-two-lines-patients-waiting", w: 1612, h: 906, pos: "40% 25%",
    en: "Dental clinic receptionist answering one phone line while a second blinks and patients wait at the front desk",
    fr: "Réceptionniste dentaire au téléphone, une deuxième ligne clignote et des patients attendent à l’accueil",
    ru: "Администратор стоматологии отвечает на звонок, вторая линия мигает, у стойки ждут пациенты" },
  "compare": { name: "answering-service-operator-near-midnight", w: 1672, h: 940, pos: "72% 38%",
    en: "Answering-service operator with a headset taking a call near midnight on a mostly empty call floor",
    fr: "Opératrice d’un service de réponse, casque sur la tête, prend un appel vers minuit dans une salle presque vide",
    ru: "Оператор службы приёма звонков в гарнитуре принимает звонок около полуночи в почти пустом зале" },
  "compare/ai-intake-vs-generic-chatbot": { name: "man-types-question-in-car-outside-office", w: 1672, h: 940, pos: "35% 22%",
    en: "Man in a parked car at night typing a long question on his phone, an envelope of documents on the seat beside him",
    fr: "La nuit, dans sa voiture, un homme tape une longue question sur son téléphone, des documents à côté de lui",
    ru: "Мужчина ночью в машине набирает на телефоне длинный вопрос, рядом на сиденье конверт с документами" },
  "compare/ai-intake-vs-crm-alone": { name: "sales-manager-sorts-unfollowed-lead-cards", w: 1672, h: 940, pos: "55% 30%",
    en: "Sales manager sorting printed lead cards into piles, most without a follow-up mark, while a colleague takes a call",
    fr: "Un directeur commercial trie des fiches de prospects, la plupart sans relance, un collègue est au téléphone",
    ru: "Руководитель продаж раскладывает карточки заявок: на большинстве нет отметки о звонке, коллега на телефоне" },
}; }
function heroKey(page) {
  const p = page || "";
  if (p === "") return "homevan"; // media-1214: the home page gets its own photo; contact/audit/thank-you/404 keep the phone art
  if (["contact", "audit", "thank-you", "404"].includes(p)) return "home";
  if (/law/.test(p)) return "law";
  if (/clinic|medical/.test(p)) return "frontdesk";
  if (/immigration/.test(p)) return "immigration";
  if (/^(for|sectors)$|local-service/.test(p)) return "local";
  if (/^(services|product|how-it-works|pricing|results)$|^compare/.test(p)) return "path";
  return "reading";
}
function stickyText() { return {
  en: { note: "Free Revenue Leak Map", audit: "Request audit", brief: "Send a request", aria: "Request" },
  fr: { note: "Carte des fuites gratuite", audit: "Demander un audit", brief: "Envoyer une demande", aria: "Demande" },
  ru: { note: "Бесплатная карта утечек", audit: "Запросить аудит", brief: "Отправить запрос", aria: "Заявка" },
}; }
function hvJs() { return "<script>/* hero loop video v3 (14.12): phones (<=768px), Save-Data, slow networks (2g/3g) and reduced motion get only the photo and its poster, not a single video byte; on desktop the sources are attached after window load and an idle moment; 720p or 1080p by drawn width; without the loop attribute it plays once and holds the last frame */(()=>{const rm=matchMedia('(prefers-reduced-motion: reduce)'),cn=navigator.connection;if(matchMedia('(max-width: 768px)').matches||cn&&(cn.saveData||/(^|-)(2g|3g)$/.test(cn.effectiveType||'')))return;const run=()=>document.querySelectorAll('video[data-hv]').forEach(v=>{const im=v.parentNode.querySelector('img');let on=0;const go=()=>{on=1;if(im)v.poster=im.currentSrc||im.src;const w=v.getBoundingClientRect().width*(devicePixelRatio||1)>1400?1920:1280;[['webm','video/webm; codecs=\"vp9\"'],['mp4','video/mp4']].forEach(([e,t])=>{const s=document.createElement('source');s.src=v.dataset.hv+'-'+w+'.'+e;s.type=t;v.appendChild(s)});v.addEventListener('playing',()=>v.classList.add('on'),{once:true});v.load();v.play().catch(()=>{})};new IntersectionObserver(es=>es.forEach(e=>{if(rm.matches)return v.pause();if(e.isIntersecting){on?v.ended||v.play().catch(()=>{}):go()}else if(on)v.pause()}),{rootMargin:'200px'}).observe(v);rm.addEventListener&&rm.addEventListener('change',()=>rm.matches?v.pause():on&&!v.ended&&v.play().catch(()=>{}))});const idle=()=>window.requestIdleCallback?requestIdleCallback(run,{timeout:3000}):setTimeout(run,300);document.readyState==='complete'?idle():addEventListener('load',idle,{once:true})})()</script>"; } // function: renderPage runs at top level before this line
var heroCssCache; // var: renderPage runs at top level before this line
function heroCss() {
  if (heroCssCache == null) heroCssCache = fs.readFileSync(path.join(root, "public/assets/hero-1112/hero.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s*\n\s*/g, "");
  return heroCssCache;
}
function injectHero1112(html, page, loc) {
  if (html.includes("ix-hero-art")) return html;
  const own = pagePhotoMap()[page];
  const key = own ? "own" : heroKey(page);
  const alt = (own ? (own[loc.code] || own.en) : (heroAltMap()[key][loc.code] || heroAltMap()[key].en)).replace(/"/g, "&quot;");
  const A = "/assets/hero-1112/";
  const P = own ? `/assets/p1214/${own.name}` : "";
  const img = own
    ? `<img src="${P}-1280.webp" srcset="${P}-640.webp 640w, ${P}-1280.webp 1280w, ${P}-1920.webp ${own.w}w" sizes="(min-width: 861px) 460px, 100vw" width="${own.w}" height="${own.h}" alt="${alt}" fetchpriority="high" style="object-position:${own.pos}">`
    : key === "homevan"
    ? `<img src="${A}home-van-1280.webp" srcset="${A}home-van-640.webp 640w, ${A}home-van-1280.webp 1280w" sizes="(max-width: 1100px) 100vw, 560px" width="1280" height="720" alt="${alt}" fetchpriority="high">`
    : `<img src="${A}${key}-wide.webp" width="1100" height="460" alt="${alt}" fetchpriority="high">`;
  let fig;
  if (/<section class="hero">\s*<div class="shell hero-grid">/.test(html)) {
    // video-1214: 8-second loop of the same frame over the home photo (photo stays for reduced motion and Save-Data)
    const vid = key === "homevan"
      ? `<video class="hv" data-hv="${A}home-van" poster="${A}home-van-640.webp" autoplay muted loop playsinline preload="none" aria-hidden="true" tabindex="-1"></video>`
      : "";
    fig = `<figure class="ix-hero-art ix-hero-art--home"><picture>${img}</picture>${vid}</figure>` + (vid ? hvJs() : "");
    html = html.replace(/(<section class="hero">\s*<div class="shell hero-grid">)/, `$1\n          ${fig}`);
  } else if (/<section class="page-hero">\s*<div class="shell">/.test(html)) {
    fig = own ? `<figure class="ix-hero-art"><picture>${img}</picture></figure>`
      : `<figure class="ix-hero-art"><picture><source media="(min-width: 861px)" srcset="${A}${key}-43.webp" width="920" height="690">${img}</picture></figure>`;
    html = html.replace(/(<section class="page-hero">\s*<div class="shell">)/, `$1\n          ${fig}`);
    if (own) {
      // the page's own photo as primaryImageOfPage (WebPage JSON-LD; the sitemap picks up the <img> by itself)
      const url = localeUrl(loc, page);
      const name = ((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || "").trim().replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "’").replace(/&quot;/g, "\"");
      const ld = { "@context": "https://schema.org", "@type": "WebPage", "@id": url + "#webpage", url, name, inLanguage: loc.code,
        primaryImageOfPage: { "@type": "ImageObject", contentUrl: `${siteUrl}${P}-1200.jpg`, width: 1200, height: Math.round(1200 * own.h / own.w), caption: own[loc.code] || own.en } };
      html = html.replace("</head>", `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>\n</head>`);
    }
  } else return html;
  html = html.replace(/(<link rel="stylesheet" href="\/assets\/site\.css"\s*\/?>)/,
    `$1\n    <style>${heroCss()}</style>\n    <script defer src="${A}sticky.js"></script>`);
  const t = stickyText()[loc.code] || stickyText().en;
  const pre = loc.dir ? `/${loc.dir}` : "";
  const [href, label] = page === "audit" ? ["#request-form", t.audit]
    : page === "contact" ? ["#brief-form", t.brief]
    : [hasLeadForm(page) ? "#request-form" : `${pre}/audit/`, t.audit];
  const bar = `<div class="ix-sticky" role="region" aria-label="${t.aria}"><span class="ix-sticky-note">${t.note}</span>` +
    `<a class="button button-primary" href="${href}">${label}</a></div>\n`;
  const i = html.lastIndexOf("</body>");
  return i < 0 ? html : html.slice(0, i) + bar + html.slice(i);
}

function applySeoMeta(html, page, loc) {
  const m = seoMeta[page || "/"]?.[loc.code];
  if (!m) return html;
  const esc = (v) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  if (m.title) {
    html = html.replace(/<title>[^<]*<\/title>/i, `<title>${esc(m.title)}</title>`);
    html = html.replace(/<meta property="og:title"[^>]*>/i, `<meta property="og:title" content="${esc(m.title)}" />`);
  }
  if (m.description) {
    html = html.replace(/<meta name="description"[^>]*>/i, `<meta name="description" content="${esc(m.description)}" />`);
    html = html.replace(/<meta property="og:description"[^>]*>/i, `<meta property="og:description" content="${esc(m.description)}" />`);
  }
  return html;
}

// Agency credit (Marketing MIX) in every page footer, link by locale
function creditFor(code) {
  const CREDIT = {
  en: { href: "https://mmix.biz/ai-systems", text: "Website development &amp; promotion —" },
  fr: { href: "https://mmix.biz/fr/ai-systems", text: "Développement et promotion de sites —" },
  ru: { href: "https://mmix.ua/zakazat-korporativnyj-sajt/", text: "Разработка и продвижение сайтов —" },
  };
  return CREDIT[code] || CREDIT.en;
}
function injectAgencyCredit(html, loc) {
  if (html.includes("mmix-credit")) return html;
  const c = creditFor(loc.code);
  const block = `      <div class="shell mmix-credit" style="margin-top:20px;font-size:0.78rem;color:rgba(255,255,255,.6)">` +
    `<a href="${c.href}" target="_blank" rel="noopener" style="display:inline-flex;flex-wrap:wrap;align-items:center;gap:10px;color:inherit;text-decoration:none;text-transform:none">` +
    `${c.text} <span style="color:inherit;font-size:inherit">Marketing MIX</span>` +
    `<span style="display:inline-flex;align-items:center;background:rgba(255,255,255,.9);border-radius:6px;padding:4px 8px">` +
    `<img src="/mmix-logo.png" alt="MMIX — Marketing Mix" width="37" height="36" loading="lazy" decoding="async" style="height:36px;width:auto;display:block"></span></a></div>\n    `;
  const i = html.lastIndexOf("</footer>");
  return i < 0 ? html : html.slice(0, i) + block + html.slice(i);
}

function translate(html, code, page) {
  const { d, re } = transFor(code, page);
  // protect <script>, <style>, comments with text sentinels
  // JSON-LD must match the visible (translated) text: translate its string
  // values that are exact dictionary keys (FAQPage questions/answers etc.)
  html = html.replace(/(<script[^>]*application\/ld\+json[^>]*>)([\s\S]*?)(<\/script>)/gi, (m, open, body, close) => {
    let data;
    try { data = JSON.parse(body); } catch { return m; }
    const walk = (v, qa = false) => {
      if (typeof v === "string") {
        const k = v.replace(/\s+/g, " ").trim();
        const t = d[k];
        if (t && t !== k && !/<[a-z]/i.test(t)) return t;
        // FAQ answers with inline links are split into several text nodes in the
        // visible HTML; translate them piece by piece the same way
        if (qa) return v.replace(re, (m, off, str) => {
          if (!wholeWord(str, off, m)) return m;
          const key = m.replace(/\s+/g, " ").trim();
          const tv = d[key];
          return (tv && tv !== key && !/<[a-z]/i.test(tv)) ? tv : m;
        });
        return v;
      }
      if (Array.isArray(v)) return v.map((x) => walk(x, qa));
      if (v && typeof v === "object") {
        const isQA = v["@type"] === "Question" || v["@type"] === "Answer";
        for (const key of Object.keys(v)) if (!key.startsWith("@") && key !== "url") v[key] = walk(v[key], qa || isQA);
      }
      return v;
    };
    const out = JSON.stringify(walk(data), null, 2).replace(/</g, "\\u003c");
    return open + "\n" + out + "\n" + close;
  });
  if (/<script[^>]*application\/ld\+json/i.test(html)) {
    const inLang = { fr: "fr-FR", ru: "ru-RU" }[code];
    if (inLang) html = html.replace(/"inLanguage":\s*"en[^"]*"/g, `"inLanguage": "${inLang}"`);
  }
  const stash = [];
  const protect = (rx) => {
    html = html.replace(rx, (m) => { stash.push(m); return `@@IXIASTASH${stash.length - 1}@@`; });
  };
  protect(/<script[\s\S]*?<\/script>/gi);
  protect(/<style[\s\S]*?<\/style>/gi);
  protect(/<!--[\s\S]*?-->/g);
  // tail 07.12: URLs and code-like attributes are never text ("blog" must not turn /blog/ into /блог/)
  protect(/\s(?:href|src|srcset|action|rel|class|id|for|name|type|lang|hreflang|target|role|loading|decoding|fetchpriority|width|height|sizes|style)="[^"]*"/gi);
  // flexible-whitespace match; normalise the hit and look up the dict
  html = html.replace(re, (m, off, str) => {
    if (!wholeWord(str, off, m)) return m;
    const key = m.replace(/\s+/g, " ").trim();
    const v = d[key];
    return (v && v !== key) ? v : m;
  });
  html = html.replace(/@@IXIASTASH(\d+)@@/g, (_, i) => stash[+i]);
  return html;
}

function localiseLinks(html, loc) {
  return html.replace(/(href|action)="(\/[^"]*)"/g, (m, attr, url) => {
    if (/^\/(assets|fonts|favicon|robots|sitemap|site\.webmanifest|llms)/.test(url)) return m;
    if (/\.(png|jpg|jpeg|svg|webp|ico|txt|xml|webmanifest|pdf)$/i.test(url)) return m;
    if (new RegExp(`^/${loc.dir}(/|$)`).test(url)) return m;
    if (enOnlyPages.has(url.split(/[?#]/)[0].replace(/^\/|\/$/g, ""))) return m;
    return `${attr}="/${loc.dir}${url}"`;
  });
}

// "Skip to content" as the first focusable element; <main> gets id="main" as the target
function injectSkipLink(html, loc) {
  const label = { en: "Skip to content", fr: "Aller au contenu", ru: "Перейти к содержимому" }[loc.code];
  if (!/<main\b/i.test(html) || html.includes('class="skip-link"')) return html;
  html = html.replace(/<main\b(?![^>]*\bid=)/i, '<main id="main"');
  const id = (html.match(/<main\b[^>]*\bid="([^"]+)"/i) || [])[1] || "main";
  return html.replace(/<body([^>]*)>/i, `<body$1>\n    <a class="skip-link" href="#${id}">${label}</a>`);
}

function injectLangSwitch(html, page, loc) {
  // EN-only pages: FR/RU switch goes to that locale's section index (blog) or home
  const swPage = (l) => enOnlyPages.has(page) && l.code !== "en"
    ? (page.startsWith("blog/") ? "blog" : "") : page;
  const items = LOCALES.map(l => {
    const cur = l.code === loc.code ? ' aria-current="true"' : "";
    // EN-only pages: FR/RU links lead to a section index, not a translation, so no hreflang on them (own100 05.12, 2nd wave)
    const hl = enOnlyPages.has(page) ? ` lang="${l.code}"` : ` hreflang="${l.code}"`;
    return `<a href="${localePath(l, swPage(l))}"${hl}${cur}>${l.code.toUpperCase()}</a>`;
  }).join("");
  const sw = `<div class="lang-switch" role="group" aria-label="Language / Langue / Язык">${items}</div>`;
  const A = APP_LABELS[loc.code] || APP_LABELS.en;
  const login = `<a class="nav-login" href="${APP_URL}/login" rel="nofollow">${A.login}</a>`;
  // Articles with their own written enquiry CTA keep the existing contact and login links.
  const signup = html.includes('class="ix-post-cover"')
    ? ""
    : `<a class="nav-trial" href="${APP_URL}/signup" rel="nofollow">${A.trial}</a>`;
  const appLinks = login + signup;
  return html.replace(/<\/nav>/i, appLinks + sw + "</nav>");
}

// ── ASSETS ────────────────────────────────────────────────
function writeRobots() {
  const robots = [
    "User-agent: *", "Allow: /", "Disallow: /thank-you/", "",
    "# AI crawlers — explicitly allowed for GEO/AEO indexing",
    "User-agent: GPTBot", "Allow: /", "",
    "User-agent: OAI-SearchBot", "Allow: /", "",
    "User-agent: ChatGPT-User", "Allow: /", "",
    "User-agent: anthropic-ai", "Allow: /", "",
    "User-agent: ClaudeBot", "Allow: /", "",
    "User-agent: PerplexityBot", "Allow: /", "",
    "User-agent: Google-Extended", "Allow: /", "",
    "User-agent: Bingbot", "Allow: /", "",
    "User-agent: Applebot", "Allow: /", "",
    "User-agent: DuckDuckBot", "Allow: /", "",
    "User-agent: ia_archiver", "Allow: /", "",
    `Sitemap: ${siteUrl}/sitemap.xml`,
  ].join("\n") + "\n";
  fs.writeFileSync(path.join(dist, "robots.txt"), robots);
}

// Cloudflare Pages answers unknown paths with the home page and HTTP 200 unless
// the build has a top-level 404.html (Yandex: "несуществующие страницы", Google:
// soft 404). Built from the rendered EN privacy page so header/footer match.
function write404() {
  let html = fs.readFileSync(path.join(dist, "privacy", "index.html"), "utf8");
  html = html
    .replace(/<title>[^<]*<\/title>/i, "<title>Page not found | IXIA Online</title>")
    .replace(/<meta name="description"[^>]*>/i, '<meta name="robots" content="noindex" />')
    .replace(/\s*<link rel="canonical"[^>]*>/i, "")
    .replace(/\s*<link rel="alternate" hreflang[^>]*>/gi, "")
    .replace(/\s*<meta property="og:[^>]*>/gi, "")
    .replace(/<main\b[^>]*>[\s\S]*<\/main>/i, `<main id="main">
      <section class="page-hero">
        <div class="shell">
          <span class="eyebrow">404</span>
          <h1>This page does not exist.</h1>
          <p class="lead">The link may be old or mistyped. Start from the home page or ask for a free leak map.</p>
          <p><a class="nav-cta" href="/">Home page</a> &nbsp; <a href="/audit/">Revenue Leak Map</a> &nbsp; <a href="/contact/">Contact</a></p>
        </div>
      </section>
    </main>`);
  html = html.replace(/<div class="ix-sticky"[\s\S]*?<\/div>\n?/, "");
  html = html.replace(/\n\s*<link rel="stylesheet" href="\/assets\/hero-1112\/hero\.css" \/>\n\s*<script defer src="\/assets\/hero-1112\/sticky\.js"><\/script>/, "");
  html = injectHero1112(html, "404", LOCALES[0]);
  fs.writeFileSync(path.join(dist, "404.html"), html);
}

// <lastmod> = when the page's own source file last changed in git (or the build
// time if the working tree has an uncommitted edit to it). One build date on every
// URL told search engines nothing about which pages were actually new.
function pageLastmod(page) {
  const rel = page ? `${page}/index.html` : "index.html";
  const today = new Date().toISOString().split("T")[0];
  try {
    const dirty = execFileSync("git", ["status", "--porcelain", "--", rel], { cwd: root, encoding: "utf8" }).trim();
    if (dirty) return today;
    const iso = execFileSync("git", ["log", "-1", "--format=%cI", "--", rel], { cwd: root, encoding: "utf8" }).trim();
    return iso || today;
  } catch {
    return today;
  }
}

function writeSitemap() {
  const priorityOf = (page) =>
      page === "" ? "1.0"
    : page === "audit" || page === "services" || page === "pricing" || page === "product" ? "0.9"
    : page === "sectors" || page === "contact" || page === "results" || page === "how-it-works" || page === "faq" ? "0.8"
    : page === "compare" || page.startsWith("compare/") || page === "for" || page.startsWith("for/") ? "0.7"
    : page === "blog" || page === "news" ? "0.7"
    : page.startsWith("blog/") || page.startsWith("news/") ? "0.65"
    : "0.5";

  const entries = [];
  for (const page of htmlPages) {
    if (page === "thank-you") continue; // noindex page, keep it out of the sitemap
    const lastmod = pageLastmod(page);
    for (const loc of localesFor(page)) {
      const alts = localesFor(page).length < 2 ? "" : localesFor(page).map(l =>
        `    <xhtml:link rel="alternate" hreflang="${l.code}" href="${localeUrl(l, page)}"/>`
      ).join("\n") +
        `\n    <xhtml:link rel="alternate" hreflang="x-default" href="${localeUrl(LOCALES[0], page)}"/>`;
      // all100 05.12: the page's own pictures (hero art, article cover) go into the sitemap as image:image
      const built = path.join(dist, loc.dir, page, "index.html");
      const imgs = fs.existsSync(built)
        ? [...new Set([...fs.readFileSync(built, "utf8").matchAll(/<img\b[^>]*\bsrc="(\/assets\/[^"?]+\.(?:webp|jpe?g|png|avif))"/gi)].map((m) => m[1]))]
        : [];
      const imgXml = imgs.map((u) => `    <image:image><image:loc>${siteUrl}${u}</image:loc></image:image>\n`).join("");
      entries.push(
        `  <url>\n    <loc>${localeUrl(loc, page)}</loc>\n    <lastmod>${lastmod}</lastmod>\n` +
        `    <changefreq>weekly</changefreq>\n    <priority>${priorityOf(page)}</priority>\n${alts ? alts + "\n" : ""}${imgXml}  </url>`
      );
    }
  }
  const sitemap =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n` +
    entries.join("\n") + `\n</urlset>\n`;
  fs.writeFileSync(path.join(dist, "sitemap.xml"), sitemap);
}

function copyDir(from, to) {
  const src = path.join(root, from);
  if (!fs.existsSync(src)) return;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(to, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(dstPath, { recursive: true });
      copyDir(path.join(from, entry.name), dstPath);
    } else {
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

// ── OWN100 05.12 (2nd wave) ──────────────────────────────────────────────
// Own JS/CSS are minified (esbuild if found, else terser for JS) and referenced with ?v=<hash>,
// so /_headers can cache them for a year; lead forms declare method="post" (site.js sends them
// by fetch, a GET fallback would build crawlable ?_honey=… URLs); home pages carry WebSite markup.
function finishAssets() {
  const esb = [process.env.ESBUILD_BIN, "/fast/projects/ai-academy-ru/node_modules/.bin/esbuild", "/fast/projects/finmozg/node_modules/.bin/esbuild"].find((p) => p && fs.existsSync(p));
  const own = ["assets/site.js", "assets/site.css", "assets/hero-1112/sticky.js", "assets/hero-1112/hero.css"];
  if (!esb) console.warn("esbuild not found: site.css goes out with comments and spaces, set ESBUILD_BIN");
  const ver = {};
  for (const rel of own) {
    const abs = path.join(dist, rel);
    if (!fs.existsSync(abs)) continue;
    try {
      if (esb) execFileSync(esb, [abs, "--minify", `--outfile=${abs}`, "--allow-overwrite", "--log-level=error", ...(rel.endsWith(".css") ? ["--loader:.css=css"] : [])]);
      else if (rel.endsWith(".js")) execFileSync("terser", [abs, "-c", "-m", "-o", abs]);
    } catch (e) { console.warn(`minify skipped for ${rel}: ${e.message}`); }
    ver["/" + rel] = crypto.createHash("md5").update(fs.readFileSync(abs)).digest("hex").slice(0, 8);
  }
  const website = (loc) => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "WebSite", name: "IXIA Online", url: localeUrl(loc, ""), inLanguage: loc.ogLocale ? loc.ogLocale.replace("_", "-") : "en-CA" })}</script>`;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "assets") walk(abs); continue; }
      if (!e.name.endsWith(".html")) continue;
      let html = fs.readFileSync(abs, "utf8");
      for (const [url, v] of Object.entries(ver)) html = html.split(`"${url}"`).join(`"${url}?v=${v}"`);
      html = html.replace(/<form data-mail-form>/g, '<form data-mail-form method="post">');
      const loc = LOCALES.find((l) => path.join(dist, l.dir, "index.html") === abs);
      if (loc && !/"@type":\s*"WebSite"/.test(html)) html = html.replace("</head>", website(loc) + "\n</head>");
      fs.writeFileSync(abs, html);
    }
  };
  walk(dist);
  nameListItems(dist);
}

// err1223: an ItemList entry that carries only a url has no name for Google's rich results (and muginai flags it);
// take the name from the H1 of the built target page, so it follows the page in every language.
function nameListItems(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "assets") nameListItems(abs); continue; }
    if (!e.name.endsWith(".html")) continue;
    const html = fs.readFileSync(abs, "utf8");
    const out = html.replace(/(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/g, (m, open, body, close) => {
      if (!body.includes("ItemList")) return m;
      const data = JSON.parse(body);
      let changed = false;
      const visit = (node) => {
        if (!node || typeof node !== "object") return;
        if (node["@type"] === "ListItem" && node.url && !node.name && !node.item) {
          // a fr/ru list points at its own language version when that page exists
          const lang = path.relative(dist, abs).split(path.sep)[0];
          const pathname = new URL(node.url, siteUrl).pathname;
          if ((lang === "fr" || lang === "ru") && !pathname.startsWith(`/${lang}/`) && fs.existsSync(path.join(dist, lang, pathname, "index.html"))) {
            node.url = `${siteUrl}/${lang}${pathname}`;
          }
          const file = path.join(dist, new URL(node.url, siteUrl).pathname, "index.html");
          const h1 = fs.existsSync(file) && (fs.readFileSync(file, "utf8").match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1];
          const name = h1 && h1.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (name) { node.name = name; changed = true; }
        }
        Object.values(node).forEach(visit);
      };
      visit(data);
      return changed ? open + JSON.stringify(data).replace(/</g, "\\u003c") + close : m;
    });
    if (out !== html) fs.writeFileSync(abs, out);
  }
}
