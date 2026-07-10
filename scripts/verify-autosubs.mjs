/**
 * Acceptance test for the live autosub projection (_projectAutosubs).
 *
 * Uses the captured season fixture (scripts/fixtures/sweep-2025-26.json):
 * for every entry and gameweek it reconstructs the PRE-sub lineup by
 * reversing the official `subs`, runs the projection with final minutes,
 * and asserts it reproduces exactly the official substitutions and the
 * official effective-XI total.
 *
 * Run: node scripts/verify-autosubs.mjs   (expects 0 mismatches)
 */
import { readFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { LeagueDataProcessor } from "../server/data-processor.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  await readFile(path.join(__dirname, "fixtures", "sweep-2025-26.json"), "utf8")
);

const processor = new LeagueDataProcessor(null);

let checked = 0;
let withSubs = 0;
let mismatches = 0;

for (const entryId of fixture.entries) {
  for (let gw = 1; gw <= 38; gw++) {
    const ev = fixture.entry_events[entryId][gw];
    if (!ev || !ev.picks.length) continue;

    const live = fixture.live[gw] ?? {};

    // Reconstruct the pre-sub lineup: swap each sub pair's positions back
    const posById = Object.fromEntries(
      ev.picks.map((p) => [p.element, p.position])
    );
    for (const sub of ev.subs) {
      const inPos = posById[sub.element_in];
      const outPos = posById[sub.element_out];
      posById[sub.element_in] = outPos;
      posById[sub.element_out] = inPos;
    }

    // Build minimal playerData objects the projection needs
    const players = ev.picks.map((p) => ({
      id: p.element,
      name: String(p.element),
      element_type: fixture.element_types[p.element] ?? 0,
      slot: posById[p.element],
      minutes: live[p.element]?.m ?? 0,
      points: live[p.element]?.p ?? 0,
      fixture_finished_all: true, // historical GW - everything finished
    }));
    const xi = players
      .filter((p) => p.slot <= 11)
      .sort((a, b) => a.slot - b.slot);
    const bench = players
      .filter((p) => p.slot > 11)
      .sort((a, b) => a.slot - b.slot);

    const projected = processor._projectAutosubs(xi, bench);

    // Compare the SETS of incoming and outgoing players (not the pairing) -
    // which slot a sub lands in is FPL bookkeeping and doesn't affect who
    // plays or the total. The totals assertion below catches any real error.
    const expected = {
      ins: new Set(ev.subs.map((s) => s.element_in)),
      outs: new Set(ev.subs.map((s) => s.element_out)),
    };
    const got = {
      ins: new Set(projected.map((s) => s.in.id)),
      outs: new Set(projected.map((s) => s.out.id)),
    };

    const officialTotal = ev.picks
      .filter((p) => p.position <= 11)
      .reduce((sum, p) => sum + (live[p.element]?.p ?? 0), 0);
    const projectedTotal = xi
      .map((p) => {
        const sub = projected.find((s) => s.out.id === p.id);
        return sub ? sub.in : p;
      })
      .reduce((sum, p) => sum + p.points, 0);

    checked++;
    if (ev.subs.length > 0) withSubs++;

    const setsEqual = (a, b) =>
      a.size === b.size && [...a].every((x) => b.has(x));
    const subsMatch =
      setsEqual(expected.ins, got.ins) && setsEqual(expected.outs, got.outs);
    if (!subsMatch || officialTotal !== projectedTotal) {
      mismatches++;
      console.log(`MISMATCH entry ${entryId} GW${gw}:`);
      console.log(
        `  expected in: [${[...expected.ins]}] out: [${[...expected.outs]}]`
      );
      console.log(`  projected in: [${[...got.ins]}] out: [${[...got.outs]}]`);
      console.log(
        `  official total ${officialTotal} vs projected ${projectedTotal}`
      );
    }
  }
}

console.log(
  `\nChecked ${checked} entry-GW combinations (${withSubs} with official autosubs)`
);
if (mismatches === 0) {
  console.log("ALL MATCH - projection reproduces every official autosub.");
} else {
  console.log(`${mismatches} MISMATCHES - projection logic needs tuning.`);
  process.exit(1);
}
