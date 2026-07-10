/**
 * Snapshots a finished season into static/legacy/<slug>.json so the Legacy
 * tab can show the full recap (race, records, draft, transfers) after the
 * Draft API wipes the season in July.
 *
 * Run while the season is still available on the API, with the app running:
 *   node scripts/snapshot-season.mjs <leagueId> <slug> [baseUrl]
 * e.g.
 *   node scripts/snapshot-season.mjs 20295 2025-26 http://localhost:5050
 *
 * Then add the season to LEGACY_SEASONS in static/app.js with
 *   data: "/static/legacy/<slug>.json"
 */
import { writeFile, mkdir } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const [leagueId, slug, baseUrl = "http://localhost:5050"] =
  process.argv.slice(2);

if (!leagueId || !slug) {
  console.error(
    "Usage: node scripts/snapshot-season.mjs <leagueId> <slug> [baseUrl]"
  );
  process.exit(1);
}

const get = async (route) => {
  const res = await fetch(`${baseUrl}/api/league/${leagueId}/${route}`);
  if (!res.ok) throw new Error(`${route}: HTTP ${res.status}`);
  return res.json();
};

console.log(`Snapshotting league ${leagueId} from ${baseUrl}...`);

const [standings, story, draft, transactions] = await Promise.all([
  get("standings"),
  get("story"),
  get("draft"),
  get("transactions"), // slow on a cold cache - fetches every GW's live data
]);

const snapshot = {
  slug,
  league_id: parseInt(leagueId, 10),
  snapshotted_at: new Date().toISOString(),
  standings,
  story,
  draft,
  transfers: {
    // The feed is dropped on purpose - years later only the summary matters
    current_gw: transactions.current_gw,
    managers: transactions.managers,
    best_pickups: transactions.best_pickups,
    worst_drops: transactions.worst_drops,
  },
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(__dirname, "..", "static", "legacy");
await mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, `${slug}.json`);
await writeFile(outFile, JSON.stringify(snapshot));

console.log(`Wrote ${outFile}`);
console.log(
  `Now add { season, data: "/static/legacy/${slug}.json", podium } to LEGACY_SEASONS in static/app.js`
);
