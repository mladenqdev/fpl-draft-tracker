import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ANA, LINKED, STANDINGS, squad, team } from './helpers/app-fixtures.mjs';
import { deferred, loadApp, plain, reply, settle, squash } from './helpers/app.mjs';

// Pick team writes a real lineup to a real FPL account

const LEGAL = ['3-4-3', '3-5-2', '4-3-3', '4-4-2', '4-5-1', '5-2-3', '5-3-2', '5-4-1'];
const START = squad().map((p) => p.element);

/** The rule itself, written independently of app.js */
function isLegalLineup(lineup, players) {
  const pos = (id) => players.find((p) => p.element === id).pos;
  const count = (wanted) => lineup.slice(0, 11).filter((id) => pos(id) === wanted).length;
  return LEGAL.includes(`${count('DEF')}-${count('MID')}-${count('FWD')}`) && count('GKP') === 1 && pos(lineup[11]) === 'GKP';
}

function pickWorld(t, { formation = '4-4-2', lineup, link = {}, fetch = {} } = {}) {
  const world = loadApp(t, { storage: LINKED, fetch });
  const saved = team(formation);
  const app = world.app({
    leagueId: '1',
    standingsData: STANDINGS,
    fplLinkConfig: { enabled: true },
    currentTab: 'live',
    currentLiveSubTab: 'pick',
    fplLink: { entryId: ANA, team: saved, lineup: lineup ?? saved.picks.map((p) => p.element), ...link }
  });
  return { world, app, saved };
}

describe('a legal formation', () => {
  test('is one of the eight FPL allows, out of every split of ten outfield players', (t) => {
    const app = loadApp(t).app();
    const accepted = [];
    for (let def = 0; def <= 10; def++) {
      for (let mid = 0; mid + def <= 10; mid++) {
        const fwd = 10 - def - mid;
        const xi = [['GKP', 1], ['DEF', def], ['MID', mid], ['FWD', fwd]].flatMap(([pos, n]) => Array(n).fill({ pos }));
        if (app.isFplFormationLegal(xi)) accepted.push(`${def}-${mid}-${fwd}`);
      }
    }
    assert.deepEqual(accepted, LEGAL);
  });

  test('has eleven players and exactly one goalkeeper', (t) => {
    const app = loadApp(t).app();
    const xi = squad('4-4-2').slice(0, 11);
    assert.equal(app.isFplFormationLegal(xi), true);
    assert.equal(app.isFplFormationLegal(xi.slice(0, 10)), false);
    assert.equal(app.isFplFormationLegal([...xi, { pos: 'MID' }]), false);
    assert.equal(app.isFplFormationLegal([{ pos: 'GKP' }, { pos: 'GKP' }, ...xi.slice(2)]), false);
    assert.equal(app.isFplFormationLegal([{ pos: 'DEF' }, ...xi.slice(1)]), false);
  });
});

describe('swap targets', () => {
  for (const formation of LEGAL) {
    test(`in a ${formation}, are for every player exactly the swaps that change something and stay legal`, (t) => {
      const { app, saved } = pickWorld(t, { formation });
      const { lineup } = app.fplLink;
      for (const selected of lineup) {
        const expected = lineup.filter((other) => {
          const [from, to] = [lineup.indexOf(selected), lineup.indexOf(other)];
          // Two starters: their order means nothing, so there is no swap
          if (from === to || (from < 11 && to < 11)) return false;
          const swapped = lineup.map((id) => (id === selected ? other : id === other ? selected : id));
          return isLegalLineup(swapped, saved.picks);
        });
        assert.deepEqual([...app.getFplSwapTargets(selected)], expected, `player ${selected}`);
      }
    });
  }

  test('follow the edited lineup, not the saved one', (t) => {
    const { app } = pickWorld(t, { formation: '4-4-2' });
    // Defender 2 for midfielder 14 makes it 3-5-2, so no defender may leave for a midfielder now
    assert.ok(app.getFplSwapTargets(2).has(14));
    app.fplLink.lineup = app.swapFplLineup(app.fplLink.lineup, 2, 14);
    const targets = [...app.getFplSwapTargets(3)];
    assert.ok(targets.every((id) => app.fplLink.team.picks.find((p) => p.element === id).pos === 'DEF'));
    assert.ok(targets.includes(2));
  });

  test('leave both goalkeepers with only each other', (t) => {
    const { app } = pickWorld(t);
    assert.deepEqual([...app.getFplSwapTargets(1)], [12]);
    assert.deepEqual([...app.getFplSwapTargets(12)], [1]);
  });
});

describe('editing the lineup', () => {
  test('swapping exchanges two players and moves nobody else', (t) => {
    const app = loadApp(t).app();
    assert.deepEqual(plain(app.swapFplLineup([1, 2, 3, 4], 2, 4)), [1, 4, 3, 2]);
  });

  test('tapping a player and then a target swaps them', (t) => {
    const { app } = pickWorld(t);
    app.tapFplPlayer(2);
    assert.equal(app.fplLink.selected, 2);
    app.tapFplPlayer(13);
    assert.deepEqual(plain(app.fplLink.lineup), app.swapFplLineup(START, 2, 13));
    assert.equal(app.fplLink.selected, null);
  });

  test('tapping the same player again only clears the selection', (t) => {
    const { app } = pickWorld(t);
    app.tapFplPlayer(2);
    app.tapFplPlayer(2);
    assert.equal(app.fplLink.selected, null);
    assert.deepEqual(plain(app.fplLink.lineup), START);
  });

  test('tapping a player that is no legal target selects that one instead', (t) => {
    const { app } = pickWorld(t);
    app.tapFplPlayer(1);
    app.tapFplPlayer(13);
    assert.equal(app.fplLink.selected, 13);
    assert.deepEqual(plain(app.fplLink.lineup), START);
  });

  test('a tap clears the message about the last save', (t) => {
    const { app } = pickWorld(t, { link: { message: { view: 'pick', text: 'Saved on FPL' } } });
    app.tapFplPlayer(2);
    assert.equal(app.fplLink.message, null);
  });

  test('reset goes back to what FPL has', (t) => {
    const { app } = pickWorld(t);
    app.tapFplPlayer(2);
    app.tapFplPlayer(13);
    app.tapFplPlayer(3);
    app.resetFplLineup();
    assert.deepEqual(plain(app.fplLink.lineup), START);
    assert.equal(app.fplLink.selected, null);
  });
});

describe('unsaved changes', () => {
  const dirtyAfter = (t, change) => {
    const { app } = pickWorld(t);
    app.fplLink.lineup = change(app, app.fplLink.lineup);
    return app.isFplLineupDirty();
  };

  test('there are none right after loading, or before anything is loaded', (t) => {
    assert.equal(pickWorld(t).app.isFplLineupDirty(), false);
    assert.equal(loadApp(t).app().isFplLineupDirty(), false);
  });

  test('a different order inside the eleven is not a change', (t) => {
    assert.equal(dirtyAfter(t, (app, lineup) => app.swapFplLineup(lineup, 2, 10)), false);
  });

  test('a different bench order is a change', (t) => {
    assert.equal(dirtyAfter(t, (app, lineup) => app.swapFplLineup(lineup, 13, 14)), true);
  });

  test('a player moving between the eleven and the bench is a change', (t) => {
    assert.equal(dirtyAfter(t, (app, lineup) => app.swapFplLineup(lineup, 1, 12)), true);
  });

  test('changing something and changing it back is not a change', (t) => {
    assert.equal(dirtyAfter(t, (app, l) => app.swapFplLineup(app.swapFplLineup(l, 2, 13), 13, 2)), false);
  });

  test('the saved lineup follows the FPL positions, whatever order the picks come in', (t) => {
    const app = loadApp(t).app();
    const picks = [{ element: 9, position: 3 }, { element: 7, position: 1 }, { element: 8, position: 2 }];
    assert.deepEqual(plain(app.getFplSavedLineup({ picks })), [7, 8, 9]);
    assert.equal(picks[0].element, 9);
  });
});

describe('loading the team', () => {
  test('asks for the connected account and shows what came back', async (t) => {
    const { world, app } = pickWorld(t, { link: { team: null, lineup: null }, fetch: { '/api/fpl/team': team('3-4-3') } });
    await app.loadFplTeam();
    assert.deepEqual(world.requests, [{ url: '/api/fpl/team', method: 'POST', body: { key: 'key-ana' } }]);
    assert.deepEqual(plain(app.fplLink.lineup), START);
    assert.equal(world.$('.pitch-formation').text, '3-4-3');
  });

  test('never replaces edits made while it was loading', async (t) => {
    const answer = deferred();
    const { app } = pickWorld(t, { fetch: { '/api/fpl/team': () => answer.promise } });
    const loading = app.loadFplTeam();
    const edited = app.swapFplLineup(app.fplLink.lineup, 2, 13);
    app.fplLink.lineup = edited;
    answer.resolve(team('5-4-1', { link: { expires_in_s: 60, refresh_count: 9 } }));
    await loading;
    assert.deepEqual(plain(app.fplLink.lineup), plain(edited));
    assert.equal(app.fplLink.status.refresh_count, 9);
  });

  test('only the newest of two loads counts', async (t) => {
    const answers = [deferred(), deferred()];
    let n = 0;
    const { app } = pickWorld(t);
    // Bypasses the queue, which would hold back the second request
    app.fplRequest = async () => answers[n++].promise;
    const [first, second] = [app.loadFplTeam(), app.loadFplTeam()];
    answers[1].resolve(team('4-4-2', { event: 21 }));
    await second;
    answers[0].resolve(team('4-4-2', { event: 20 }));
    await first;
    assert.equal(app.fplLink.team.event, 21);
  });

  test('an answer for an account that was switched away from is dropped', async (t) => {
    const answer = deferred();
    const { app } = pickWorld(t, { fetch: { '/api/fpl/team': () => answer.promise } });
    const loading = app.loadFplTeam();
    app.fplLink = { entryId: 102 };
    answer.resolve(team());
    await loading;
    assert.deepEqual(plain(app.fplLink), { entryId: 102 });
  });

  test('a failure is shown with a way to try again, above the last known team', async (t) => {
    const { world, app } = pickWorld(t, { fetch: { '/api/fpl/team': reply(502, { error: 'FPL did not answer' }) } });
    await app.loadFplTeam();
    assert.equal(world.$('#fplViewCard .fpl-link-error').text, 'FPL did not answer');
    assert.ok(world.$('[data-fpl-action="reload-team"]'));
    assert.ok(world.$('.pitch'));
  });

  test('a selected player who left the squad is no longer selected', (t) => {
    const { app } = pickWorld(t, { link: { selected: 15 } });
    const next = team();
    next.picks[14].element = 99;
    app.applyFplTeam(next);
    assert.equal(app.fplLink.selected, null);
  });
});

describe('saving the lineup', () => {
  test('sends the eleven starters and the bench in order, and nothing else', async (t) => {
    const { world, app } = pickWorld(t, { fetch: { '/api/fpl/team/save': team() } });
    app.tapFplPlayer(2);
    app.tapFplPlayer(14);
    app.tapFplPlayer(13);
    app.tapFplPlayer(15);
    await app.saveFplLineup();
    assert.deepEqual(world.requests, [
      {
        url: '/api/fpl/team/save',
        method: 'POST',
        body: { key: 'key-ana', starting: [1, 14, 3, 4, 5, 6, 7, 8, 9, 10, 11], bench: [12, 15, 2, 13] }
      }
    ]);
  });

  test('takes over the team FPL answered with and says so', async (t) => {
    const answer = team();
    // FPL has the last word, even when it is not what was sent
    [answer.picks[1].position, answer.picks[12].position] = [13, 2];
    const { world, app } = pickWorld(t, { fetch: { '/api/fpl/team/save': answer } });
    await app.saveFplLineup();
    assert.deepEqual(plain(app.fplLink.lineup.slice(0, 3)), [1, 13, 3]);
    assert.equal(app.isFplLineupDirty(), false);
    assert.equal(app.fplLink.saving, false);
    assert.equal(world.$('#fplViewCard .fpl-link-success').text, 'Saved on FPL');
  });

  test('a second tap on save while saving sends nothing', async (t) => {
    const answer = deferred();
    const { world, app } = pickWorld(t, { fetch: { '/api/fpl/team/save': () => answer.promise } });
    const saving = app.saveFplLineup();
    app.saveFplLineup();
    answer.resolve(team());
    await saving;
    assert.equal(world.requests.length, 1);
  });

  test('every control is disabled while saving', async (t) => {
    const answer = deferred();
    const { world, app } = pickWorld(t, { fetch: { '/api/fpl/team/save': () => answer.promise } });
    const saving = app.saveFplLineup();
    assert.ok(world.$$('#fplSection button').length > 15);
    assert.ok(world.$$('#fplSection button').every((b) => b.disabled));
    answer.resolve(team());
    await saving;
    assert.ok(world.$$('#fplSection button').every((b) => !b.disabled));
  });

  test('a refused save keeps the edits and shows the reason', async (t) => {
    const { world, app } = pickWorld(t, {
      fetch: { '/api/fpl/team/save': reply(400, { error: 'The deadline has passed', code: 'closed' }) }
    });
    app.tapFplPlayer(2);
    app.tapFplPlayer(13);
    await app.saveFplLineup();
    assert.equal(app.isFplLineupDirty(), true);
    assert.equal(world.$('#fplViewCard .fpl-link-error').text, 'The deadline has passed');
    assert.ok(world.$('[data-fpl-action="save-pick"]'));
  });

  test('when the squad changed meanwhile the edits are dropped and the team is loaded again', async (t) => {
    const { world, app } = pickWorld(t, {
      fetch: {
        '/api/fpl/team/save': reply(409, { error: 'Your squad changed', code: 'stale_team' }),
        '/api/fpl/team': team('3-5-2')
      }
    });
    await app.saveFplLineup();
    await settle();
    assert.deepEqual(world.requests.map((r) => r.url), ['/api/fpl/team/save', '/api/fpl/team']);
    assert.equal(world.$('.pitch-formation').text, '3-5-2');
    assert.equal(world.$('#fplViewCard .fpl-link-error').text, 'Your squad changed');
  });

  test('an answer for an account that was switched away from is dropped', async (t) => {
    const answer = deferred();
    const { app } = pickWorld(t, { fetch: { '/api/fpl/team/save': () => answer.promise } });
    const saving = app.saveFplLineup();
    app.fplLink = { entryId: 102 };
    answer.resolve(team());
    await saving;
    assert.deepEqual(plain(app.fplLink), { entryId: 102 });
  });
});

describe('the pick team screen', () => {
  const show = (t, options) => {
    const { world, app } = pickWorld(t, options);
    app.renderFplLink();
    return { world, app, card: world.$('#fplViewCard') };
  };

  test('shows the gameweek, the deadline, the formation and the expected points of the eleven', (t) => {
    const { world, card } = show(t, { formation: '5-3-2' });
    assert.equal(card.querySelector('h3').text, 'Gameweek 19');
    assert.equal(squash(card.querySelector('.fpl-view-header p').text), 'Deadline Wed, Dec 30, 05:30 PM');
    assert.equal(world.$('.fpl-formation-badge').text, '22.0xP5-3-2');
    const rows = world.$$('.pitch-row').map((row) => row.elements.length);
    assert.deepEqual(rows, [1, 5, 3, 2]);
  });

  test('labels the bench goalkeeper and numbers the other substitutes', (t) => {
    const { world } = show(t);
    assert.deepEqual(world.$$('.fpl-bench-slot').map((slot) => slot.firstElementChild.text), ['GK', '1', '2', '3']);
  });

  test('leaves the total out when a starter has no prediction', (t) => {
    const { app, world } = pickWorld(t);
    app.fplLink.team.picks[4].ep_next = null;
    app.renderFplLink();
    assert.equal(world.$('.fpl-formation-badge').text, '4-4-2');
    assert.equal(world.$('[data-id="5"] .fpl-pick-ep'), null);
  });

  test('marks the selected player and his targets and dims the rest', (t) => {
    const { world, app } = show(t, { link: { selected: 1 } });
    const state = (id) => world.$(`.player-card[data-id="${id}"]`).classList.names.filter((n) => n.startsWith('is-'));
    assert.deepEqual([state(1), state(12), state(5)], [['is-selected'], ['is-target'], ['is-dimmed']]);
    assert.equal(world.$('.player-card[data-id="1"]').getAttribute('aria-pressed'), 'true');
    assert.equal(world.$('.fpl-hint').text, 'Tap a highlighted player to swap');
    app.tapFplPlayer(1);
    assert.deepEqual(state(5), []);
    assert.equal(world.$('.fpl-hint').text, 'Tap a player to start a swap');
  });

  test('offers saving only when there is something to save', (t) => {
    const { world, app } = show(t);
    assert.equal(world.$('[data-fpl-action="save-pick"]'), null);
    app.tapFplPlayer(2);
    app.tapFplPlayer(13);
    assert.ok(world.$('[data-fpl-action="save-pick"]'));
    assert.ok(world.$('[data-fpl-action="reset-pick"]'));
  });

  test('has a loading, a failed and an empty state', (t) => {
    const without = { team: null, lineup: null };
    assert.equal(show(t, { link: without }).card.text, 'Loading your team...');
    assert.equal(show(t, { link: { ...without, teamError: 'No luck' } }).card.text, 'No luck Try again');
    const { app, world } = pickWorld(t);
    app.applyFplTeam({ ...team(), picks: [] });
    app.renderFplLink();
    assert.match(world.$('#fplViewCard').text, /No squad on FPL yet/);
  });

  test('works by tapping: select, swap, save', async (t) => {
    const { world, app } = pickWorld(t, { fetch: { '/api/fpl/team/save': team() } });
    app.setupFplLink();
    app.renderFplLink();
    world.$('.player-card[data-id="2"] .player-name-tag').click();
    world.$('.player-card[data-id="13"]').click();
    world.$('[data-fpl-action="save-pick"]').click();
    await settle();
    assert.equal(world.requests[0].body.starting[1], 13);
    assert.equal(world.requests[0].body.bench[1], 2);
  });
});
