import { initialPortfolio } from "./cms.mjs";
const pages = {
  "/": [
    "home",
    "Portfolio",
    "Liz’s Open Studio",
    "The Open",
    "Studio",
    "Paint with strangers, follow a Kubernetes cluster, or book a face-painting session. Three working projects from Liz’s studio.",
    "A sunlit painting table with poppies, brush jars and a botanical sketchbook.",
    "Explore the projects",
    "#projects",
  ],
  "/wall": [
    "wall",
    "Open Wall",
    "Open Wall · Liz’s Open Studio",
    "The Open",
    "Wall",
    "Leave a brushstroke on today’s public canvas. Come back tomorrow for a fresh wall and a new color-mixing challenge.",
    "A mural artist sweeps a brush across a wall of vermilion and sage shapes.",
    "Start painting",
    "#workspace",
  ],
  "/system-dashboard": [
    "system",
    "System Dashboard",
    "System Dashboard · Liz’s Open Studio",
    "System",
    "Dashboard",
    "Read a Kubernetes cluster like a field journal. Trace CPU, memory, workload health and the overnight report.",
    "A painted server rack with orange Ethernet cables beside a monitor showing system health graphs.",
    "Explore the readings",
    "#workspace",
  ],
  "/reservations": [
    "booking",
    "Reservations",
    "Face-painting reservations · Liz’s Open Studio",
    "Face painting",
    "by Liz",
    "Butterfly portraits, private parties and group workshops. Find an open time in your time zone and reserve with your email.",
    "A painter completes a monarch butterfly design on a sitter’s cheek.",
    "Find a time",
    "#workspace",
  ],
};
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ],
  );
const artwork = (key) => "/" + key + ".webp";
function projects(content) {
  const items = [
    [
      "/wall",
      "Public drawing room",
      "Open Wall",
      "Paint on the shared canvas or mix a color for today’s challenge.",
    ],
    [
      "/system-dashboard",
      "Infrastructure",
      "System Dashboard",
      "Follow a Kubernetes cluster from a single node to a daily health report.",
    ],
    [
      "/reservations",
      "Studio calendar",
      "Face painting",
      "Pick a portrait, a workshop or a party and reserve an open time.",
    ],
  ];
  return (
    '<section id="projects" class="work"><h2>Selected projects</h2><div class="edition-grid">' +
    items
      .map(([url, label, title, copy]) => {
        const key = pages[url][0];
        return (
          '<a class="edition-card" href="' +
          url +
          '"><img class="card-art" src="' +
          (key === "system" ? "/system-dashboard-home.webp" : artwork(key)) +
          '" alt="" width="1200" height="800" loading="lazy"><div><small>' +
          label +
          "</small><h3>" +
          esc(content[key + "Title"] || title) +
          "</h3><p>" +
          esc(content[key + "Text"] || copy) +
          '</p><img class="card-glyph" src="/glyph-' +
          key +
          '.svg" alt="" width="34" height="34"></div></a>'
        );
      })
      .join("") +
    "</div></section>"
  );
}
function botanicalGallery(content) {
  const flowers = [
    ["poppy", "Orange Iceland poppy with loose pen flourishes"],
    ["iris", "Blue bearded iris in a hand-lettered botanical study"],
    ["cosmos", "Peach cosmos and calligraphic ink on ivory paper"],
  ];
  const plates = flowers
    .map(
      ([id, alt]) =>
        '<button type="button" class="flower-plate" aria-haspopup="dialog"><img loading="lazy" width="680" height="680" src="/' +
        id +
        '-study.webp" alt="' +
        alt +
        '"><span class="plate-name">' +
        esc(content[id + "Caption"]) +
        "</span></button>",
    )
    .join("");
  return (
    '<section class="botanical-folio" aria-labelledby="studies-heading"><h2 id="studies-heading">Botanical <em>studies</em></h2><div class="botanical-grid">' +
    plates +
    '</div></section><dialog id="plateViewer" aria-label="Botanical study viewer"><button class="small" type="button" data-close autofocus>Close</button><figure><img alt=""><figcaption></figcaption></figure><div class="actions"><button class="small" type="button" data-prev>Previous study</button><button class="small" type="button" data-next>Next study</button></div></dialog>'
  );
}
function biography(c) {
  return (
    '<section class="bio-spread" id="about-liz" aria-labelledby="bio-title"><div class="bio-art"><img src="/flower-letter.webp" alt="Pressed blue cornflowers and yellow buttercups beside a brass-nibbed dip pen and sweeping ink flourishes" width="1000" height="600" loading="lazy"></div><div class="bio-copy"><img src="/floral-ornament.webp" alt="" class="floral-stamp" width="80" height="80" loading="lazy"><h2 id="bio-title">' +
    esc(c.aboutTitle) +
    "</h2><p>" +
    esc(c.biography) +
    "</p><h3>" +
    esc(c.resumeTitle) +
    "</h3><p>" +
    esc(c.resume) +
    "</p></div></section>"
  );
}
export function pageResponse(request, template, content = initialPortfolio) {
  const url = new URL(request.url),
    path = url.pathname,
    origin = url.origin;
  if (!["GET", "HEAD"].includes(request.method)) return null;
  const send = (body, type, other = {}) =>
    new Response(request.method === "HEAD" ? null : body, {
      headers: {
        "Content-Type": type,
        "Referrer-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
        ...other,
      },
    });
  if (path === "/journal")
    return Response.redirect(
      new URL("/system-dashboard" + url.search, origin),
      308,
    );
  if (path === "/robots.txt")
    return send(
      "User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: " +
        origin +
        "/sitemap.xml\n",
      "text/plain; charset=utf-8",
    );
  if (path === "/sitemap.xml")
    return send(
      '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        Object.keys(pages)
          .map((p) => "<url><loc>" + esc(origin + p) + "</loc></url>")
          .join("") +
        "</urlset>",
      "application/xml",
    );
  if (path === "/studio-editor") {
    const html = template
      .replace(
        "<!--META-->",
        '<title>Portfolio editor · Liz’s Open Studio</title><meta name="robots" content="noindex,nofollow">',
      )
      .replace("<!--HERO-->", "")
      .replace("<!--PROJECTS-->", "")
      .replace('data-studio=""', 'data-studio="editor"');
    return send(html, "text/html; charset=utf-8", {
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    });
  }
  if (!Object.hasOwn(pages, path)) return null;
  const [
      key,
      label,
      defaultTitle,
      firstWord,
      secondWord,
      defaultIntro,
      alt,
      cta,
      target,
    ] = pages[path],
    canonical = origin + path,
    og = origin + "/og-" + key + ".jpg";
  const isHome = key === "home",
    title = isHome ? content.seoTitle : defaultTitle,
    line = isHome ? content.headline : firstWord,
    script = isHome ? content.lettering : secondWord,
    intro = isHome ? content.intro : defaultIntro,
    desc = isHome ? content.seoDescription : defaultIntro;
  const ld = {
    "@context": "https://schema.org",
    "@type":
      key === "home"
        ? "ProfilePage"
        : key === "booking"
          ? "WebPage"
          : "WebApplication",
    name: title,
    url: canonical,
    description: desc,
    image: og,
    ...(key === "home"
      ? { mainEntity: { "@type": "Person", name: "Liz", url: canonical } }
      : {}),
  };
  const meta =
    "<title>" +
    esc(title) +
    '</title><meta name="description" content="' +
    esc(desc) +
    '"><link rel="canonical" href="' +
    esc(canonical) +
    '">' +
    Object.entries({
      "og:type": "website",
      "og:locale": "en_US",
      "og:site_name": "Liz’s Open Studio",
      "og:title": title,
      "og:description": desc,
      "og:url": canonical,
      "og:image": og,
      "og:image:width": "1200",
      "og:image:height": "630",
      "og:image:alt": alt,
      "og:image:type": "image/jpeg",
    })
      .map(([k, v]) => '<meta property="' + k + '" content="' + esc(v) + '">')
      .join("") +
    '<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="' +
    esc(title) +
    '"><meta name="twitter:description" content="' +
    esc(desc) +
    '"><meta name="twitter:image" content="' +
    esc(og) +
    '"><script type="application/ld+json">' +
    JSON.stringify(ld).replace(/</g, "\\u003c") +
    "</script>";
  const hero =
    '<section class="art-hero"><div class="art-copy"><p class="edition-label"><img src="/glyph-' +
    key +
    '.svg" alt="" width="28" height="28">' +
    (key === "home" ? "Art &amp; cloud engineering" : label) +
    "</p><h1>" +
    esc(line) +
    "<em>" +
    esc(script) +
    '</em></h1><p class="dek">' +
    esc(intro) +
    '</p><a href="' +
    target +
    '" class="btn">' +
    cta +
    ' <span class="arrow" aria-hidden="true"></span></a></div><figure class="art-plate"><img class="hero-img" src="' +
    artwork(key) +
    '" width="1200" height="800" fetchpriority="high" alt="' +
    alt +
    '"></figure></section>';
  const html = template
    .replace("<!--META-->", () => meta)
    .replace("<!--HERO-->", () => hero)
    .replace("<!--PROJECTS-->", () =>
      key === "home"
        ? projects(content) + biography(content) + botanicalGallery(content)
        : "",
    )
    .replace('data-studio=""', 'data-studio="' + key + '"')
    .replace(
      'data-page="' + key + '"',
      'data-page="' + key + '" aria-current="page"',
    )
    .replace(
      "<!--EMBED-->",
      key === "booking" && url.searchParams.get("embed") === "1" ? "embed" : "",
    );
  return send(html, "text/html; charset=utf-8", {
    "Cache-Control": "no-cache",
  });
}
