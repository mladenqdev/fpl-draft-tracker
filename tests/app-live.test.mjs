import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ANA, BORIS, STANDINGS, livePlayer, liveTeam } from './helpers/app-fixtures.mjs';
import { deferred, loadApp, plain, reply, settle } from './helpers/app.mjs';

const MINUTE = 60 * 1000;
const NOW = '2026-12-28T10:00:00Z';
const inMinutes = (n) => new Date(Date.parse(NOW) + n * MINUTE).toISOString();

const liveUrl = (id) => `/api/league/1/live/${id}`;

function liveWorld(t, { fetch = {}, fields = {} } = {}) {
  const world = loadApp(t, { now: NOW, fetch });
  const app = world.app({ leagueId: '1', standingsData: STANDINGS, liveEntryId: ANA, currentTab: 'live', ...fields });
  app.renderLiveTeamSelector();
  return { world, app };
}

describe('how often the live points are refreshed', () => {
  const scheduled = (t, status) => {
    const { world, app } = liveWorld(t);
    let refreshes = 0;
    app.refreshLiveData = () => refreshes++;
    app.liveData = { live_status: status && { has_fixtures_scheduled: true, all_finished: false, live: false, ...status } };
    app.scheduleLivePolling();
    return { world, app, count: () => refreshes };
  };

  test('every 30 seconds while a match is on', (t) => {
    const { world, count } = scheduled(t, { live: true });
    world.clock.tick(29_000);
    assert.equal(count(), 0);
    world.clock.tick(1000);
    assert.equal(count(), 1);
    world.clock.tick(5 * MINUTE);
    assert.equal(count(), 11);
  });

  test('every 2 minutes from 45 minutes before kickoff', (t) => {
    const { world, count } = scheduled(t, { next_kickoff: inMinutes(45) });
    world.clock.tick(2 * MINUTE - 1);
    assert.equal(count(), 0);
    world.clock.tick(1);
    assert.equal(count(), 1);
    world.clock.tick(4 * MINUTE);
    assert.equal(count(), 3);
  });

  test('not until 45 minutes before a later kickoff, then once', (t) => {
    const { world, count } = scheduled(t, { next_kickoff: inMinutes(180) });
    assert.deepEqual(world.clock.pending(), [{ delay: 135 * MINUTE, repeat: false }]);
    world.clock.tick(135 * MINUTE);
    assert.equal(count(), 1);
    assert.deepEqual(world.clock.pending(), []);
  });

  test('not at all when everything is finished, nothing is scheduled or nothing is known', (t) => {
    for (const status of [
      { all_finished: true, live: true },
      { has_fixtures_scheduled: false, live: true },
      { next_kickoff: null },
      null
    ]) {
      assert.deepEqual(scheduled(t, status).world.clock.pending(), []);
    }
  });

  test('scheduling again replaces the timer instead of adding one', (t) => {
    const { world, app } = scheduled(t, { live: true });
    app.scheduleLivePolling();
    app.scheduleLivePolling();
    assert.equal(world.clock.pending().length, 1);
  });

  test('a timer set for one team never refreshes another', (t) => {
    const { world, app, count } = scheduled(t, { live: true });
    app.liveEntryId = BORIS;
    world.clock.tick(MINUTE);
    assert.equal(count(), 0);
    assert.deepEqual(world.clock.pending(), []);
  });

  test('after a failure it tries again once in 2 minutes, for the same team only', (t) => {
    const { world, app, count } = scheduled(t, { live: true });
    app.scheduleLiveRetry();
    assert.deepEqual(world.clock.pending(), [{ delay: 2 * MINUTE, repeat: false }]);
    world.clock.tick(2 * MINUTE);
    assert.equal(count(), 1);
    app.scheduleLiveRetry();
    app.liveEntryId = BORIS;
    world.clock.tick(2 * MINUTE);
    assert.equal(count(), 1);
  });
});

describe('point changes', () => {
  test('are the differences since the last answer, bench included', (t) => {
    const app = loadApp(t).app();
    const points = (a, b) => ({ starting_xi: [{ id: 1, display_points: a }], bench: [{ id: 2, display_points: b }] });
    assert.deepEqual(plain(app.detectPointChanges(points(2, 1))), {});
    assert.deepEqual(plain(app.detectPointChanges(points(6, 0))), { 1: 4, 2: -1 });
    assert.deepEqual(plain(app.detectPointChanges(points(6, 0))), {});
  });

  test('ignore the provisional bonus', (t) => {
    const app = loadApp(t).app();
    const withBonus = (bonus) => ({ starting_xi: [{ id: 1, display_points: 5, points: 5 + bonus, bonus }] });
    app.detectPointChanges(withBonus(0));
    assert.deepEqual(plain(app.detectPointChanges(withBonus(3))), {});
  });

  test('a player who scored his first points from zero counts too', (t) => {
    const app = loadApp(t).app();
    app.detectPointChanges({ bench: [{ id: 1, display_points: 0 }] });
    assert.deepEqual(plain(app.detectPointChanges({ bench: [{ id: 1, display_points: 1 }] })), { 1: 1 });
  });
});

describe('loading the live team', () => {
  test('draws the pitch, says it is live and starts polling', async (t) => {
    const { world, app } = liveWorld(t, { fetch: { [liveUrl(ANA)]: liveTeam() } });
    await app.loadLiveData();
    assert.equal(world.$('.pitch-points').text, '47');
    assert.equal(world.$('#liveStatus').text, 'Live');
    assert.equal(world.$('#liveIndicator').classList.contains('connected'), true);
    assert.equal(world.$('#liveUpdatedContainer').classList.contains('hidden'), false);
    assert.deepEqual(world.clock.pending(), [{ delay: 30_000, repeat: true }]);
  });

  test('a failure says so and does not poll', async (t) => {
    const { world, app } = liveWorld(t, { fetch: { [liveUrl(ANA)]: reply(500, {}) } });
    await app.loadLiveData();
    assert.equal(world.$('#livePitchContainer').text, 'Failed to load live data Try again');
    assert.equal(world.$('#liveStatus').text, 'Disconnected');
    assert.deepEqual(world.clock.pending(), []);
  });

  test('needs a league and a team', async (t) => {
    const { world, app } = liveWorld(t, { fields: { liveEntryId: null } });
    await app.loadLiveData();
    await app.refreshLiveData();
    assert.deepEqual(world.requests, []);
  });

  test('a failure gives the reason and can be tried again', async (t) => {
    const answers = [reply(200, { error: 'FPL is updating' }), liveTeam()];
    const { world, app } = liveWorld(t, { fetch: { [liveUrl(ANA)]: () => answers.shift() } });
    await app.loadLiveData();
    assert.match(world.$('#livePitchContainer').text, /^Failed to load live data: FPL is updating/);
    world.$('#livePitchContainer button').click();
    await settle();
    assert.equal(world.$('.pitch-points').text, '47');
  });

  test('a slow failure of the team picked first does not replace the second', async (t) => {
    const slow = deferred();
    const { world, app } = liveWorld(t, { fetch: { [liveUrl(ANA)]: () => slow.promise, [liveUrl(BORIS)]: liveTeam() } });
    const first = app.loadLiveData();
    app.liveEntryId = BORIS;
    await app.loadLiveData();
    slow.resolve(reply(500, {}));
    await first;
    assert.equal(world.$('.pitch-points').text, '47');
    assert.equal(world.$('#liveStatus').text, 'Live');
  });

  test('a slow answer for the team picked first does not replace the second', async (t) => {
    const slow = deferred();
    const { world, app } = liveWorld(t, {
      fetch: { [liveUrl(ANA)]: () => slow.promise, [liveUrl(BORIS)]: liveTeam({ total_points: 22 }) }
    });
    const first = app.loadLiveData();
    app.liveEntryId = BORIS;
    await app.loadLiveData();
    slow.resolve(liveTeam({ total_points: 11 }));
    await first;
    assert.equal(world.$('.pitch-points').text, '22');
  });

  test('a slow refresh of the team picked first does not replace the second', async (t) => {
    const slow = deferred();
    const { world, app } = liveWorld(t, {
      fetch: { [liveUrl(ANA)]: () => slow.promise, [liveUrl(BORIS)]: liveTeam({ total_points: 22 }) }
    });
    const refresh = app.refreshLiveData();
    app.liveEntryId = BORIS;
    await app.loadLiveData();
    slow.resolve(liveTeam({ total_points: 11 }));
    await refresh;
    assert.equal(world.$('.pitch-points').text, '22');
  });

  for (const method of ['loadLiveData', 'refreshLiveData']) {
    for (const [where, leave] of [
      ['leaving Live', (world, app) => app.switchTab('games')],
      ['the app went to the background', (world) => (world.document.hidden = true)]
    ]) {
      for (const [what, answer] of [['an answer', liveTeam()], ['a failure', reply(500, {})]]) {
        test(`${method}: ${what} that arrives after ${where} does not start polling again`, async (t) => {
          const slow = deferred();
          const { world, app } = liveWorld(t, { fetch: { [liveUrl(ANA)]: () => slow.promise } });
          world.spy(app, 'loadGamesData');
          const request = app[method]();
          leave(world, app);
          slow.resolve(answer);
          await request;
          assert.deepEqual(world.clock.pending(), []);
        });
      }
    }
  }
});

describe('refreshing the live team', () => {
  test('marks the cards whose points changed', async (t) => {
    const answers = [liveTeam(), liveTeam({ bench: [livePlayer(5, { display_points: 8 })] })];
    const { world, app } = liveWorld(t, { fetch: () => answers.shift() });
    await app.refreshLiveData();
    assert.equal(world.$$('.points-changed').length, 0);
    await app.refreshLiveData();
    assert.deepEqual(world.$$('.points-changed').map((c) => c.dataset.playerId), ['5']);
  });

  test('only the newest answer applies', async (t) => {
    const [slow, fast] = [deferred(), deferred()];
    const answers = [slow, fast];
    const { world, app } = liveWorld(t, { fetch: () => answers.shift().promise });
    const first = app.refreshLiveData();
    const second = app.refreshLiveData();
    fast.resolve(liveTeam({ total_points: 50 }));
    await second;
    slow.resolve(liveTeam({ total_points: 40 }));
    await first;
    assert.equal(world.$('.pitch-points').text, '50');
  });

  test('a late failure of an older request is ignored', async (t) => {
    const slow = deferred();
    const answers = [() => slow.promise, () => liveTeam()];
    const { world, app } = liveWorld(t, { fetch: () => answers.shift()() });
    const first = app.refreshLiveData();
    await app.refreshLiveData();
    slow.reject(new Error('timeout'));
    await first;
    assert.equal(world.$('#liveStatus').text, 'Live');
  });

  for (const method of ['loadLiveData', 'refreshLiveData']) {
    for (const [what, late] of [['answer', (slow) => slow.resolve(liveTeam())], ['failure', (slow) => slow.reject(new Error('timeout'))]]) {
      test(`${method}: the late ${what} of an older request leaves the spinner of the newer one`, async (t) => {
        const [slow, newer] = [deferred(), deferred()];
        const answers = [liveTeam(), slow.promise, newer.promise];
        const { world, app } = liveWorld(t, { fetch: () => answers.shift() });
        // The spinner is part of the pitch
        await app.loadLiveData();
        const spinning = () => !world.$('#pitchSpinner').classList.contains('hidden');
        const first = app[method]();
        const second = app.refreshLiveData();
        late(slow);
        await first;
        assert.equal(spinning(), true);
        newer.resolve(liveTeam());
        await second;
        assert.equal(spinning(), false);
      });
    }
  }

  test('an error body with status 200 is not drawn', async (t) => {
    const answers = [liveTeam(), reply(200, { error: 'Too many requests' })];
    const { world, app } = liveWorld(t, { fetch: () => answers.shift() });
    await app.loadLiveData();
    await app.refreshLiveData();
    assert.equal(app.liveData.total_points, 47);
    assert.equal(world.$('.pitch-points').text, '47');
    assert.equal(world.$('#liveStatus').text, 'Disconnected');
  });

  test('a failure keeps the last pitch, says it is disconnected and tries again later', async (t) => {
    const answers = [liveTeam(), reply(502, {}), liveTeam({ total_points: 99 })];
    const { world, app } = liveWorld(t, { fetch: () => answers.shift() });
    await app.loadLiveData();
    await app.refreshLiveData();
    assert.equal(world.$('.pitch-points').text, '47');
    assert.equal(world.$('#liveStatus').text, 'Disconnected');
    world.clock.tick(2 * MINUTE);
    await settle();
    assert.equal(world.$('.pitch-points').text, '99');
    assert.equal(world.$('#liveStatus').text, 'Live');
  });
});

describe('the pitch', () => {
  const draw = (t, data) => {
    const { world, app } = liveWorld(t);
    app.liveData = data;
    app.renderPitch();
    return { world, app };
  };

  test('puts everybody in the row of his position and shows both totals', (t) => {
    const { world } = draw(t, liveTeam());
    const rows = world.$$('.pitch-row').map((row) => row.querySelectorAll('.player-card').map((c) => c.dataset.playerId));
    assert.deepEqual(rows, [['1'], ['2'], ['3'], ['4']]);
    assert.equal(world.$('.pitch-formation').text, '1-1-1');
    assert.equal(world.$('.bench-title').text, 'Bench (6 pts)');
    assert.equal(world.$$('.bench-players .player-card').length, 1);
  });

  test('says when the lineup is not out yet', (t) => {
    const { world } = draw(t, liveTeam({ lineup_available: false }));
    assert.equal(world.$('#livePitchContainer').text, 'Lineup not available yet');
  });

  test('a tap on a card opens that player', (t) => {
    const { world } = draw(t, liveTeam());
    world.$('.player-card[data-player-id="5"] .player-name-tag').click();
    assert.equal(world.$('#playerModal').classList.contains('hidden'), false);
    assert.equal(world.$('#playerModal h3').text, 'Live Player 5');
  });
});

describe('a player on the pitch', () => {
  const card = (t, extra, change) => {
    const world = loadApp(t);
    const host = world.document.createElement('div');
    host.innerHTML = world.app().renderPlayerCard(livePlayer(9, extra), change);
    return { el: host.firstElementChild, tag: host.querySelector('.player-points-tag'), find: (s) => host.querySelector(s) };
  };

  test('shows the opponent until his match starts', (t) => {
    const { tag, find } = card(t, { fixture_started: false, has_played: false, minutes: 0, goals: 2, bonus: 1 });
    assert.equal(tag.text, 'CHE (H)');
    assert.equal(tag.classList.contains('fixture-display'), true);
    assert.equal(find('.player-events'), null);
    assert.equal(find('.bonus-badge'), null);
  });

  test('shows points without the bonus, and the bonus apart', (t) => {
    const { el, tag, find } = card(t, { points: 11, display_points: 8, bonus: 3, bonus_provisional: true });
    assert.equal(tag.text, '8');
    assert.equal(find('.bonus-badge').text, '+3');
    assert.equal(find('.bonus-badge').classList.contains('provisional'), true);
    assert.equal(el.classList.contains('has-bonus'), true);
  });

  test('shows zero points as zero', (t) => {
    assert.equal(card(t, { points: 3, display_points: 0 }).tag.text, '0');
  });

  test('is coloured while playing and grey when finished or out', (t) => {
    const tone = (extra) => ['has-points', 'finished'].find((c) => card(t, extra).tag.classList.contains(c));
    assert.equal(tone({}), 'has-points');
    assert.equal(tone({ fixture_finished: true }), 'finished');
    assert.equal(tone({ chance_of_playing: 0 }), 'finished');
  });

  test('shows what he did, the shield only for defenders and goalkeepers', (t) => {
    const all = { goals: 2, assists: 1, clean_sheet: 1, yellow_cards: 1, red_cards: 1, penalties_saved: 1, own_goals: 1 };
    assert.equal(card(t, { ...all, position: 'DEF' }).find('.player-events').text, '⚽⚽🅰️🛡️🟨🟥🧤😬');
    assert.equal(card(t, { ...all, position: 'MID' }).find('.player-events').text, '⚽⚽🅰️🟨🟥🧤😬');
  });

  test('shows no event icons after a quiet match', (t) => {
    assert.equal(card(t, { position: 'DEF' }).find('.player-events'), null);
  });

  test('shows a projected substitution on both players', (t) => {
    assert.equal(card(t, { projected: true }).find('.auto-badge').text, 'AUTO');
    const out = card(t, { projected_out: true });
    assert.equal(out.find('.out-badge').text, 'OUT');
    assert.equal(out.el.classList.contains('projected-out'), true);
  });

  test('has a bar for each doubtful chance of playing', (t) => {
    for (const chance of [0, 25, 50, 75]) assert.ok(card(t, { chance_of_playing: chance }).find(`.chance-${chance}`));
    for (const chance of [100, null]) assert.equal(card(t, { chance_of_playing: chance }).find('.availability-bar'), null);
  });

  test('is marked only when his points changed', (t) => {
    assert.equal(card(t, {}, 3).el.classList.contains('points-changed'), true);
    assert.equal(card(t, {}, undefined).el.classList.contains('points-changed'), false);
  });
});

describe('the live player window', () => {
  const show = (t, extra) => {
    const world = loadApp(t);
    const host = world.document.createElement('div');
    host.innerHTML = world.app().renderPlayerModalContent(livePlayer(9, extra));
    const stats = Object.fromEntries(
      host.querySelectorAll('.modal-stats-grid .modal-stat-item').map((item) => item.elements.map((e) => e.text))
    );
    return { host, stats, match: host.querySelector('.full-width').text };
  };

  test('shows points, opponent and how far the match is', (t) => {
    assert.equal(show(t, { minutes: 63 }).match, "vs CHE (H) 63'");
    assert.equal(show(t, { fixture_finished: true }).match, 'vs CHE (H) FT');
    assert.equal(show(t, { fixture_started: false }).match, 'vs CHE (H) Not started');
    assert.equal(show(t, { points: 12 }).host.querySelector('.modal-player-points').text, '12 Points');
  });

  test('tells starters, substitutes and unused players apart', (t) => {
    assert.equal(show(t, { minutes: 90, started: 1 }).stats.Minutes, '90 (Started)');
    assert.equal(show(t, { minutes: 20, started: 0 }).stats.Minutes, '20 (Sub)');
    assert.equal(show(t, { minutes: 0, started: 0 }).stats.Minutes, '0');
  });

  test('lists expected goals for attackers and the defensive figures for defenders', (t) => {
    const figures = { expected_goals: 0.456, expected_assists: 0.1, clean_sheet: 1, goals_conceded: 2, expected_goals_conceded: 1.5 };
    assert.deepEqual(show(t, { ...figures, position: 'FWD' }).stats, { Minutes: '90 (Started)', xG: '0.46', xA: '0.10', BPS: '10' });
    assert.deepEqual(show(t, { ...figures, position: 'DEF' }).stats, {
      Minutes: '90 (Started)', 'Clean Sheet': '✓', 'Goals Conceded': '2', xGC: '1.50', BPS: '10'
    });
  });

  test('lists everything else only when it happened', (t) => {
    const { stats } = show(t, {
      goals: 1, assists: 2, saves: 3, defensive_contribution: 11, yellow_cards: 1, red_cards: 1, own_goals: 1,
      penalties_saved: 1, penalties_missed: 1, bonus: 3, bonus_provisional: true
    });
    assert.deepEqual(stats, {
      Minutes: '90 (Started)', Goals: '1', Assists: '2', Saves: '3', 'Def. Contrib.': '11', 'Yellow Card': '1',
      'Red Card': '1', 'Own Goals': '1', 'Pen Saved': '1', 'Pen Missed': '1', BPS: '10', 'Bonus (prov.)': '3'
    });
    assert.equal(show(t, { bonus: 2 }).stats.Bonus, '2');
    assert.deepEqual(show(t, { position: 'DEF' }).stats, { Minutes: '90 (Started)', BPS: '10' });
  });

  test('before the match there is no BPS line, and news shows when there is some', (t) => {
    const { host, stats } = show(t, { fixture_started: false, started: 0, minutes: 0, news: 'Knock' });
    assert.deepEqual(stats, { Minutes: '0' });
    assert.equal(host.querySelector('.modal-player-news').text, 'Knock');
  });

  test('does not open without live data or for a player who is not in the team', (t) => {
    const { world, app } = liveWorld(t);
    app.openPlayerModal(3);
    app.liveData = liveTeam();
    app.openPlayerModal(999);
    assert.equal(world.$('#playerModal').classList.contains('hidden'), true);
  });
});
