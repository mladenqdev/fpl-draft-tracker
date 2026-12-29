/**
 * Acceptance test for the live autosub projection.
 *
 * Uses the captured season (scripts/fixtures/sweep-2025-26.json): for every
 * entry and gameweek it puts the lineup back as it was before the official
 * `subs`, runs the whole live view on it (getLiveTeam) as if the last match
 * had just ended, and compares the projected substitutions and the total with
 * the official ones.
 *
 * Which clubs had no match or two is read out of everybody's minutes, so
 * gameweeks 31 and 34 (blank) and 26, 33 and 36 (double) are the real ones;
 * who played whom is made up. See tests/helpers/server-golden.mjs.
 *
 * Run: node scripts/verify-autosubs.mjs   (expects 0 mismatches)
 */
import { LeagueDataProcessor } from "../server/data-processor.js";
import {
  GAMEWEEKS,
  clubOf,
  clubsWithMatches,
  goldenGameweek,
  officialPoints,
  sweep,
} from "../tests/helpers/server-golden.mjs";

let checked = 0;
let withSubs = 0;
let blankSubs = 0;
let mismatches = 0;

const sameIds = (a, b) =>
  String([...a].sort((x, y) => x - y)) === String([...b].sort((x, y) => x - y));

for (const entryId of sweep.entries) {
  for (const gw of GAMEWEEKS) {
    const { picks, subs } = sweep.entry_events[entryId][gw];
    if (!picks.length) continue;

    const client = goldenGameweek(entryId, gw, { beforeSubs: true });
    const view = await new LeagueDataProcessor(client).getLiveTeam(1, entryId);

    // Compare the SETS of incoming and outgoing players (not the pairing) -
    // which slot a sub lands in is FPL bookkeeping and doesn't affect who
    // plays or the total. The totals check below catches any real error.
    const expected = {
      ins: subs.map((s) => s.element_in),
      outs: subs.map((s) => s.element_out),
    };
    const got = {
      ins: view.projected_subs.map((s) => s.in_id),
      outs: view.projected_subs.map((s) => s.out_id),
    };
    const officialTotal = officialPoints(entryId, gw);

    checked++;
    if (subs.length > 0) withSubs++;
    const blank = clubsWithMatches(gw, 0);
    blankSubs += expected.outs.filter((id) => blank.includes(clubOf(id))).length;

    if (
      !sameIds(expected.ins, got.ins) ||
      !sameIds(expected.outs, got.outs) ||
      officialTotal !== view.total_points
    ) {
      mismatches++;
      console.log(`MISMATCH entry ${entryId} GW${gw}:`);
      console.log(`  expected in: [${expected.ins}] out: [${expected.outs}]`);
      console.log(`  projected in: [${got.ins}] out: [${got.outs}]`);
      console.log(
        `  official total ${officialTotal} vs projected ${view.total_points}`
      );
    }
  }
}

console.log(
  `\nChecked ${checked} entry-GW combinations (${withSubs} with official autosubs, ` +
    `${blankSubs} substitutions of a player whose club had no match)`
);
if (mismatches === 0) {
  console.log("ALL MATCH - projection reproduces every official autosub.");
} else {
  console.log(`${mismatches} MISMATCHES - projection logic needs tuning.`);
  process.exit(1);
}
