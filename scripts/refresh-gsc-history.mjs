/**
 * Дописывает свежие дни Search Console к уже сохранённому ряду.
 * Старые сутки не удаляет. Секреты в файл не пишет.
 *
 * Запуск: node scripts/refresh-gsc-history.mjs
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const ENV_PATH = "/Users/test/Desktop/checking-sites/.env";
const CSV_PATH = "/Users/test/Desktop/checking-sites/sites.csv";
const FALLBACK_URL =
  "https://raw.githubusercontent.com/AlexanderBezugliy/checking-sites/e3fbec2c2eccbaebd6b81685ccb028d135fe1627/status.json";
const OUT_PATH = path.join(ROOT, "public/gsc-history.json");
const PROGRESS_PATH = path.join(ROOT, ".gsc-run/progress.json");
const GAP_START = "2026-10-20";
const CONCURRENCY = 6;

function readEnvJson(name) {
  const text = fs.readFileSync(ENV_PATH, "utf8");
  const line = text.split("\n").find((item) => item.startsWith(`${name}=`));
  if (!line) throw new Error(`В .env нет ${name}`);
  return JSON.parse(line.slice(name.length + 1));
}

function addDays(ymd, days) {
  const [year, month, day] = ymd.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  utc.setUTCDate(utc.getUTCDate() + days);
  return utc.toISOString().slice(0, 10);
}

function windowEnd(now = new Date()) {
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return addDays(ymd, -3);
}

function splitCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (c === '"') inQuotes = false;
      else cur += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function loadAccounts() {
  const lines = fs.readFileSync(CSV_PATH, "utf8").split(/\r?\n/).filter(Boolean);
  const headers = splitCsvLine(lines[0]).map((item) => item.trim());
  const domainAt = headers.indexOf("domain");
  const accountAt = headers.indexOf("account");
  const byDomain = new Map();
  for (const line of lines.slice(1)) {
    const cols = splitCsvLine(line);
    const domain = String(cols[domainAt] || "").trim().toLowerCase();
    const account = String(cols[accountAt] || "").trim().toLowerCase();
    if (!domain || !account || byDomain.has(domain)) continue;
    byDomain.set(domain, account);
  }
  return byDomain;
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function asDays(value) {
  if (!Array.isArray(value)) return [];
  const days = [];
  for (const point of value) {
    if (!Array.isArray(point) || typeof point[0] !== "string") continue;
    const pos = Number(point[3]);
    days.push([
      point[0],
      Number(point[1]) || 0,
      Number(point[2]) || 0,
      Number.isFinite(pos) ? pos : null,
    ]);
  }
  return days;
}

function mergeDays(previous, rows) {
  const map = new Map();
  for (const day of previous) map.set(day[0], day);
  for (const row of rows) {
    const day = row.keys && row.keys[0];
    if (!day) continue;
    const pos = Number(row.position);
    map.set(day, [
      day,
      Number(row.clicks) || 0,
      Number(row.impressions) || 0,
      Number.isFinite(pos) ? Math.round(pos * 100) / 100 : null,
    ]);
  }
  return [...map.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

async function loadPrevious() {
  const response = await fetch(FALLBACK_URL);
  if (!response.ok) throw new Error(`Снимок кликов HTTP ${response.status}`);
  const payload = await response.json();
  const hosts = {};
  for (const row of payload.data || []) {
    const host = hostOf(row.url);
    const gsc = row.gsc;
    if (!host || !gsc || hosts[host]) continue;
    hosts[host] = {
      siteUrl: gsc.siteUrl || null,
      days: asDays(gsc.days),
      end: gsc.end || null,
      checked_at: gsc.checked_at || payload.gsc_last_update || null,
      error: gsc.error || null,
    };
  }
  return hosts;
}

function loadProgress(end) {
  try {
    const saved = JSON.parse(fs.readFileSync(PROGRESS_PATH, "utf8"));
    if (saved.end !== end || !saved.hosts) return {};
    return saved.hosts;
  } catch {
    return {};
  }
}

function saveProgress(end, hosts) {
  fs.mkdirSync(path.dirname(PROGRESS_PATH), { recursive: true });
  fs.writeFileSync(PROGRESS_PATH, JSON.stringify({ end, hosts }));
}

async function tokenFor(cache, client, accounts, email) {
  const hit = cache.get(email);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  const refresh = accounts[email] && accounts[email].refreshToken;
  if (!refresh) throw new Error("нет refresh token");
  const body = new URLSearchParams({
    client_id: client.client_id,
    client_secret: client.client_secret,
    refresh_token: refresh,
    grant_type: "refresh_token",
  });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = await response.json().catch(() => ({}));
  if (!json.access_token) {
    throw new Error(json.error || `token HTTP ${response.status}`);
  }
  cache.set(email, {
    token: json.access_token,
    exp: Date.now() + (json.expires_in || 3600) * 1000,
  });
  return json.access_token;
}

async function queryRange(token, siteUrl, start, end) {
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      startDate: start,
      endDate: end,
      dimensions: ["date"],
      type: "web",
      dataState: "all",
      rowLimit: 250,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(json.error?.message || `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return json.rows || [];
}

async function queryHost(token, domain, start, end) {
  const primary = `sc-domain:${domain}`;
  try {
    const rows = await queryRange(token, primary, start, end);
    return { rows, siteUrl: primary };
  } catch (error) {
    if (error.status !== 403) throw error;
  }
  const fallback = `https://${domain}/`;
  const rows = await queryRange(token, fallback, start, end);
  return { rows, siteUrl: fallback };
}

async function runPool(items, worker) {
  let cursor = 0;
  async function loop() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, loop));
}

async function main() {
  const client = readEnvJson("GSC_CLIENT_SECRET_JSON").web;
  const accounts = readEnvJson("GSC_ACCOUNTS_JSON");
  if (!client?.client_id || !client?.client_secret) {
    throw new Error("GSC_CLIENT_SECRET_JSON без web client");
  }
  const end = windowEnd();
  const checkedAt = new Date().toISOString();
  console.log(`Окно добора ${GAP_START} … ${end}`);
  const previous = await loadPrevious();
  const catalog = loadAccounts();
  const hosts = loadProgress(end);
  for (const [host, saved] of Object.entries(previous)) {
    if (!hosts[host]) hosts[host] = saved;
  }

  const jobs = [];
  for (const [domain, account] of catalog) {
    if (!accounts[account]?.refreshToken) continue;
    if (hosts[domain]?.fresh) continue;
    jobs.push({ domain, account });
  }
  console.log(`Уже в ряду ${Object.keys(hosts).length}, запросить ${jobs.length}`);

  const tokens = new Map();
  let done = 0;
  let failed = 0;
  let freshClicks = 0;

  await runPool(jobs, async (job) => {
    const prior = hosts[job.domain] || { days: [], siteUrl: null, end: null };
    try {
      const token = await tokenFor(tokens, client, accounts, job.account);
      const result = await queryHost(token, job.domain, GAP_START, end);
      const days = mergeDays(prior.days || [], result.rows);
      let addedClicks = 0;
      for (const row of result.rows) addedClicks += Number(row.clicks) || 0;
      freshClicks += addedClicks;
      hosts[job.domain] = {
        siteUrl: result.siteUrl,
        days,
        end,
        checked_at: checkedAt,
        error: null,
        fresh: true,
      };
    } catch (error) {
      failed += 1;
      hosts[job.domain] = {
        ...prior,
        end: prior.end || end,
        error: String(error.message || error).slice(0, 180),
        fresh: true,
      };
    }
    done += 1;
    if (done % 25 === 0 || done === jobs.length) {
      saveProgress(end, hosts);
      console.log(`готово ${done}/${jobs.length}, сбоев ${failed}, новых кликов ${freshClicks}`);
    }
  });

  const published = {};
  let keptDays = 0;
  let freshDays = 0;
  for (const [host, saved] of Object.entries(hosts)) {
    const days = asDays(saved.days);
    keptDays += days.filter((day) => day[0] < GAP_START).length;
    freshDays += days.filter((day) => day[0] >= GAP_START).length;
    published[host] = {
      siteUrl: saved.siteUrl || null,
      days,
      end: saved.fresh ? end : saved.end || end,
      checked_at: saved.checked_at || checkedAt,
      error: saved.error || null,
    };
  }

  const file = {
    gsc_last_update: checkedAt,
    end,
    hosts: published,
  };
  fs.writeFileSync(OUT_PATH, JSON.stringify(file));
  fs.rmSync(PROGRESS_PATH, { force: true });
  console.log(
    `Записан ${OUT_PATH}: сайтов ${Object.keys(published).length}, старых суток ${keptDays}, новых суток ${freshDays}, сбоев ${failed}`,
  );
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
