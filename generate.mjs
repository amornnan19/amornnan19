#!/usr/bin/env node
// Generates animated SVG profile cards (Catppuccin Frappé) from GitHub data.
// Zero dependencies. Needs GITHUB_TOKEN (or GH_TOKEN) in the environment.
//
//   GITHUB_TOKEN=$(gh auth token) node generate.mjs [username] [featured-repo]
//
// Output: dist/stats.svg, dist/languages.svg, dist/contributions.svg, dist/featured.svg
//
// Design rules (keep them when editing):
// - Quiet chrome: one Frappé neutral ramp, hairline borders, no glows or color washes.
// - One accent (Frappé green). It marks the contributions figure, the leading language
//   and the heatmap — the heatmap is the one bright moment across the README.
// - Every card ends in the same mono status line, e.g. "● <login> · updated daily".
//   No dates in the cards: a date changes every day, which would make the workflow
//   commit every day even when nothing else changed.
// - Every card has the same width (the contributions grid decides it), so the
//   README reads as one column.
// - Motion plays once on load and then rests. Base styles are always the FINAL state;
//   animations start from hidden with fill-mode "both", so a renderer that skips
//   animation, or a reduced-motion viewer, still sees the finished card.
// - All positions sit on a 4px grid.

import { mkdir, readFile, writeFile } from "node:fs/promises";

const USER = process.argv[2] || process.env.CARD_USER || "amornnan19";
const FEATURED = process.argv[3] || process.env.CARD_FEATURED || "";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const OUT = "dist";

if (!TOKEN) {
  console.error("GITHUB_TOKEN is not set. Locally: GITHUB_TOKEN=$(gh auth token) node generate.mjs");
  process.exit(1);
}

// Catppuccin Frappé, used as one neutral ramp plus a single accent.
const C = {
  card: "#292c3c",       // mantle
  raised: "#414559",     // surface0: empty cells, bar track
  text: "#c6d0f5",       // primary
  secondary: "#a5adce",  // subtext0
  muted: "#949cbb",      // overlay2, about 5:1 on the card
  hairline: "rgba(198,208,245,0.08)",
  accent: "#a6d189",     // green
};
// Languages after the leading one: neutral steps of the ramp, lightest first.
const NEUTRAL_STEPS = ["#949cbb", "#737994", "#626880", "#51576d"];
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Noto Sans JP', 'Yu Gothic', Helvetica, Arial, sans-serif`;
const MONO = `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
const PAD = 24;

// Header card copy. Name, location and website come from the GitHub profile.
const PROFILE = {
  tagline: "常に次のレベルを目指して",
  taglineEn: "Always aiming for the next level",
  role: "Software engineer",
  location: "NST, Thailand", // overrides the profile's "NST,TH"; empty string falls back to it
  status: "operational",
};

// ---------- data ----------

async function gql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${TOKEN}`, "Content-Type": "application/json", "User-Agent": "profile-cards" },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(`GitHub API: ${JSON.stringify(json.errors || json)}`);
  return json.data;
}

const QUERY = `
query($login: String!) {
  user(login: $login) {
    login name location websiteUrl
    followers { totalCount }
    repositories(first: 100, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false, orderBy: {field: STARGAZERS, direction: DESC}) {
      totalCount
      nodes {
        name description url stargazerCount forkCount pushedAt
        primaryLanguage { name color }
        languages(first: 10, orderBy: {field: SIZE, direction: DESC}) { edges { size node { name color } } }
      }
    }
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount contributionLevel } }
      }
    }
  }
}`;

// ---------- helpers ----------

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => n.toLocaleString("en-US");
const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Card shell: solid surface, hairline border, title, optional subtitle, status line at the bottom.
function card({ w, h, title, label, subtitle, body, status, style = "" }) {
  const name = label || title;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(name)}">
<title>${esc(name)}</title>
<style>
  text { font-family: ${FONT}; }
  .mono, .mono text { font-family: ${MONO}; font-variant-numeric: tabular-nums; }
  .title { fill: ${C.text}; font-size: 15px; font-weight: 500; }
  .sub { fill: ${C.secondary}; font-size: 12px; }
  .label { fill: ${C.secondary}; font-size: 12px; }
  .meta { fill: ${C.muted}; font-size: 12px; }
  .rise { animation: rise 400ms ${EASE} both; }
  @keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  ${style}
  @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
</style>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="12" fill="${C.card}" stroke="${C.hairline}"/>
${title ? `<text class="title" x="${PAD}" y="40">${esc(title)}</text>` : ""}
${subtitle ? `<text class="sub" x="${PAD}" y="60">${subtitle}</text>` : ""}
${body}
<line x1="0" y1="${h - 40}" x2="${w}" y2="${h - 40}" stroke="${C.hairline}"/>
<circle cx="${PAD + 3}" cy="${h - 20}" r="3" fill="${C.accent}"/>
<text class="mono meta" x="${PAD + 12}" y="${h - 16}">${status}</text>
</svg>
`;
}

// A figure that rolls up once: each digit is a 0-9 column that slides to its value.
// Mono font, so every character has the same advance and the columns line up.
let rollId = 0;
function rollingNumber(value, x, y, { size = 28, color = C.text, delay = 0 } = {}) {
  const chars = fmt(value).split("");
  const lh = Math.round(size * 1.2);
  const cw = size * 0.6;
  const id = `roll${rollId++}`;
  let out = `<clipPath id="${id}"><rect x="${x - 2}" y="${y - Math.round(size * 0.8)}" width="${Math.ceil(chars.length * cw) + 4}" height="${Math.round(size * 1.05)}"/></clipPath><g clip-path="url(#${id})" class="mono" fill="${color}" font-size="${size}" font-weight="500">`;
  chars.forEach((ch, i) => {
    const cx = (x + i * cw).toFixed(1);
    if (!/\d/.test(ch)) { out += `<text x="${cx}" y="${y}">${ch}</text>`; return; }
    const end = -Number(ch) * lh;
    const column = Array.from({ length: 10 }, (_, k) => `<text x="${cx}" y="${y + k * lh}">${k}</text>`).join("");
    out += `<g style="transform:translateY(${end}px);animation:${id}d${i} 900ms ${EASE} ${delay + i * 40}ms both">${column}</g>`;
    out += `<style>@keyframes ${id}d${i} { from { transform: translateY(0); } to { transform: translateY(${end}px); } }</style>`;
  });
  return out + "</g>";
}

const statusFor = (d) => `${esc(d.login)} · updated daily`;

// ---------- cards ----------

function statsCard(d) {
  const w = d.wideWidth, h = 200, col = (w - PAD * 2) / 4;
  const items = [
    { label: "Contributions", value: d.contributions, caption: "last 12 months", color: C.accent },
    { label: "Repositories", value: d.repos, caption: "public" },
    { label: "Stars", value: d.stars, caption: "on own repos" },
    { label: "Followers", value: d.followers, caption: "on GitHub" },
  ];
  const body = items.map((it, i) => {
    const x = PAD + i * col + (i > 0 ? 16 : 0);
    const sep = i > 0 ? `<line x1="${PAD + i * col}" y1="72" x2="${PAD + i * col}" y2="144" stroke="${C.hairline}"/>` : "";
    return `${sep}<g class="rise" style="animation-delay:${i * 50}ms">
      <text class="label" x="${x}" y="84">${it.label}</text>
      ${rollingNumber(it.value, x, 116, { color: it.color || C.text, size: it.value >= 10000 ? 24 : 28, delay: 100 + i * 50 })}
      <text class="meta" x="${x}" y="140">${it.caption}</text>
    </g>`;
  }).join("");
  return card({ w, h, title: "At a glance", body, status: statusFor(d) });
}

function languagesCard(d) {
  const langs = d.languages.slice(0, 5);
  const w = d.wideWidth, barY = 80, rowTop = 112, rowH = 28;
  const h = rowTop + Math.max(langs.length, 1) * rowH + 40;
  const colorOf = (i) => (i === 0 ? C.accent : NEUTRAL_STEPS[(i - 1) % NEUTRAL_STEPS.length]);
  const barW = w - PAD * 2;
  let x = PAD;
  const segments = langs.map((l, i) => {
    const sw = (barW * l.pct) / 100;
    const seg = `<rect x="${x.toFixed(2)}" y="${barY}" width="${Math.max(sw, 0).toFixed(2)}" height="8" fill="${colorOf(i)}"/>`;
    x += sw;
    return seg;
  }).join("");
  const rows = langs.map((l, i) => {
    const y = rowTop + i * rowH;
    const pct = l.pct < 1 ? "<1%" : `${Math.round(l.pct)}%`;
    return `<g class="rise" style="animation-delay:${200 + i * 50}ms">
      <rect x="${PAD}" y="${y - 9}" width="8" height="8" rx="2" fill="${colorOf(i)}"/>
      <text x="${PAD + 16}" y="${y}" fill="${C.text}" font-size="13">${esc(truncate(l.name, 28))}</text>
      <text class="mono label" x="${w - PAD}" y="${y}" text-anchor="end">${esc(pct)}</text>
    </g>`;
  }).join("");
  const body = langs.length === 0
    ? `<text class="label" x="${PAD}" y="${barY + 8}">No language data yet</text>`
    : `<clipPath id="bar"><rect x="${PAD}" y="${barY}" width="${barW}" height="8" rx="4"/></clipPath>
       <rect x="${PAD}" y="${barY}" width="${barW}" height="8" rx="4" fill="${C.raised}"/>
       <g clip-path="url(#bar)"><g class="grow">${segments}</g></g>
       ${rows}`;
  return card({
    w, h, title: "Languages", subtitle: "Share of code across public repositories", body, status: statusFor(d),
    style: `.grow { transform-box: fill-box; transform-origin: left; animation: grow 700ms ${EASE} 100ms both; }
      @keyframes grow { from { transform: scaleX(0); } to { transform: scaleX(1); } }`,
  });
}

function contributionsCard(d) {
  const weeks = d.weeks;
  const cell = 10, step = 14, top = 96;
  const w = PAD * 2 + weeks.length * step - (step - cell);
  const h = top + 7 * step - (step - cell) + 24 + 40;
  const level = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
  const shade = (lv) => (lv === 0 ? `fill="${C.raised}"` : `fill="${C.accent}" fill-opacity="${[0, 0.3, 0.55, 0.8, 1][lv]}"`);

  let months = "", lastMonthX = -Infinity, prevMonth = -1;
  const columns = weeks.map((wk, wi) => {
    const x = PAD + wi * step;
    const first = wk.contributionDays[0];
    const m = new Date(first.date + "T00:00:00Z").getUTCMonth();
    if (m !== prevMonth && wi > 0 && x - lastMonthX >= 3 * step) {
      months += `<text class="mono meta" x="${x}" y="${top - 8}">${MONTHS[m]}</text>`;
      lastMonthX = x;
    }
    prevMonth = m;
    const cells = wk.contributionDays.map((day) => {
      const dow = new Date(day.date + "T00:00:00Z").getUTCDay();
      const lv = level[day.contributionLevel] ?? 0;
      return `<rect x="${x}" y="${top + dow * step}" width="${cell}" height="${cell}" rx="2" ${shade(lv)}><title>${day.contributionCount} on ${day.date}</title></rect>`;
    }).join("");
    return `<g class="col" style="animation-delay:${wi * 12}ms">${cells}</g>`;
  }).join("");

  // Legend, right aligned on the title line. Mono 12px advances 7.2px per character.
  const moreW = 4 * 7.2, lessW = 4 * 7.2;
  const squaresEnd = w - PAD - moreW - 8;
  const squaresStart = squaresEnd - (5 * step - (step - cell));
  const legend = `<text class="mono meta" x="${squaresStart - 8 - lessW}" y="40">Less</text>
    ${[0, 1, 2, 3, 4].map((lv, i) => `<rect x="${squaresStart + i * step}" y="31" width="${cell}" height="${cell}" rx="2" ${shade(lv)}/>`).join("")}
    <text class="mono meta" x="${w - PAD}" y="40" text-anchor="end">More</text>`;

  return card({
    w, h, title: "Contributions",
    subtitle: `${fmt(d.contributions)} in the last year · ${fmt(d.activeDays)} active days`,
    body: legend + months + columns, status: statusFor(d),
    style: `.col { animation: fade 400ms ${EASE} both; } @keyframes fade { from { opacity: 0; } to { opacity: 1; } }`,
  });
}

// lucide icons (24px grid), drawn at 16px with a 1.5px stroke.
const ICON = {
  star: `<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>`,
  fork: `<circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/>`,
};
const icon = (name, x, y) => `<g transform="translate(${x} ${y}) scale(0.6667)" fill="none" stroke="${C.muted}" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round">${ICON[name]}</g>`;

function wrap(text, n) {
  const lines = [];
  let cur = "";
  for (const word of text.split(/\s+/)) {
    if ((cur + " " + word).trim().length > n) { lines.push(cur); cur = word; } else cur = (cur + " " + word).trim();
  }
  if (cur) lines.push(cur);
  return lines;
}

// Profile header: name and tagline on the left, facts on the right, the same status line.
// Width matches the contributions card so the README's top and bottom edges line up.
function headerCard(d) {
  const w = d.wideWidth, h = 172, split = Math.round(w * 0.58);
  const site = (d.website || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
  const facts = [
    ["role", PROFILE.role],
    ["based in", PROFILE.location || (d.location || "").replace(/\s*,\s*/g, ", ")],
    ["site", site],
  ].filter(([, v]) => v);
  const left = `<g class="rise">
      <text x="${PAD}" y="52" fill="${C.text}" font-size="24" font-weight="500">${esc(d.name || d.login)}</text>
      <text x="${PAD}" y="84" fill="${C.text}" font-size="15">${esc(PROFILE.tagline)}</text>
      <text class="sub" x="${PAD}" y="108" style="font-size:13px">${esc(PROFILE.taglineEn)}</text>
    </g>`;
  const right = `<line x1="${split - PAD}" y1="32" x2="${split - PAD}" y2="116" stroke="${C.hairline}"/>
    ${facts.map(([k, v], i) => `<g class="rise" style="animation-delay:${100 + i * 50}ms">
      <text class="mono meta" x="${split}" y="${52 + i * 28}">${esc(k)}</text>
      <text x="${split + 88}" y="${52 + i * 28}" fill="${C.text}" font-size="13">${esc(v)}</text>
    </g>`).join("")}`;
  return card({
    w, h, label: `${d.name || d.login} · ${PROFILE.taglineEn}`, body: left + right,
    status: `${esc(PROFILE.status)} · ${esc(d.login)}`,
  });
}

function featuredCard(repo, d) {
  const w = d.wideWidth;
  if (!repo) return card({ w, h: 104, title: "No public repository yet", body: "", status: statusFor(d) });
  const lines = repo.description ? wrap(repo.description, Math.floor((w - PAD * 2) / 7)).slice(0, 2) : [];
  const metaY = 64 + lines.length * 20;
  const h = metaY + 24 + 40;
  const lang = repo.primaryLanguage;
  let mx = PAD;
  let meta = "";
  if (lang) {
    meta += `<circle cx="${mx + 4}" cy="${metaY - 4}" r="4" fill="${C.muted}"/><text class="label" x="${mx + 16}" y="${metaY}">${esc(lang.name)}</text>`;
    mx += 16 + lang.name.length * 7 + 20;
  }
  meta += `${icon("star", mx, metaY - 12)}<text class="mono label" x="${mx + 24}" y="${metaY}">${fmt(repo.stargazerCount)}</text>`;
  mx += 24 + String(repo.stargazerCount).length * 7.2 + 20;
  meta += `${icon("fork", mx, metaY - 12)}<text class="mono label" x="${mx + 24}" y="${metaY}">${fmt(repo.forkCount)}</text>`;
  const body = `${lines.map((l, i) => `<text class="sub" x="${PAD}" y="${64 + i * 20}">${esc(l)}</text>`).join("")}
    <g class="rise">${meta}</g>`;
  return card({
    w, h, title: truncate(repo.name, 48), body,
    status: `${esc(d.login)}/${esc(truncate(repo.name, 60))}`,
  });
}

// ---------- main ----------

const { user } = await gql(QUERY, { login: USER });
if (!user) throw new Error(`User ${USER} not found`);

const repos = user.repositories.nodes;
const langBytes = new Map();
for (const r of repos) for (const e of r.languages.edges) langBytes.set(e.node.name, (langBytes.get(e.node.name) || 0) + e.size);
const totalBytes = [...langBytes.values()].reduce((a, b) => a + b, 0) || 1;
const languages = [...langBytes.entries()].sort((a, b) => b[1] - a[1]).map(([name, size]) => ({ name, pct: (size / totalBytes) * 100 }));

const cal = user.contributionsCollection.contributionCalendar;
const days = cal.weeks.flatMap((w) => w.contributionDays);
const data = {
  login: user.login,
  name: user.name,
  location: user.location,
  website: user.websiteUrl,
  stars: repos.reduce((a, r) => a + r.stargazerCount, 0),
  repos: user.repositories.totalCount,
  followers: user.followers.totalCount,
  contributions: cal.totalContributions,
  activeDays: days.filter((d) => d.contributionCount > 0).length,
  weeks: cal.weeks,
  wideWidth: PAD * 2 + cal.weeks.length * 14 - 4, // same as the contributions card
  languages,
};
// Featured repo: the one named in CARD_FEATURED (or the 2nd argument) if set, otherwise
// the most-starred public repo that is not the profile repo, with ties going to the
// most recently pushed one.
const candidates = repos
  .filter((r) => r.name.toLowerCase() !== user.login.toLowerCase())
  .sort((a, b) => b.stargazerCount - a.stargazerCount || b.pushedAt.localeCompare(a.pushedAt));
const featured = repos.find((r) => r.name === FEATURED) || candidates[0] || repos[0];

await mkdir(OUT, { recursive: true });
const files = {
  "header.svg": headerCard(data),
  "stats.svg": statsCard(data),
  "languages.svg": languagesCard(data),
  "contributions.svg": contributionsCard(data),
  "featured.svg": featuredCard(featured, data),
};
for (const [name, svg] of Object.entries(files)) await writeFile(`${OUT}/${name}`, svg);

// Keep the README's featured link pointing at whichever repo the card shows.
if (featured) {
  const readme = await readFile("README.md", "utf8").catch(() => null);
  if (readme) {
    const next = readme.replace(
      /<a href="[^"]*"><img src="dist\/featured\.svg" alt="[^"]*"/,
      `<a href="${featured.url}"><img src="dist/featured.svg" alt="Featured repository: ${esc(featured.name)}"`,
    );
    if (next !== readme) { await writeFile("README.md", next); console.log("Updated README featured link"); }
  }
}
console.log(`Wrote ${Object.keys(files).map((f) => `${OUT}/${f}`).join(", ")}`);
console.log(JSON.stringify({ ...data, weeks: data.weeks.length, featured: featured?.name }));
