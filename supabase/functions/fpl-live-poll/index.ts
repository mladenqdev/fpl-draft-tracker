// fpl-live-poll: pozvana svakih 60s iz pg_cron-a (preko pg_net, sa x-push-secret).
// Za svaki tim koji ima pretplatu povuce nas vec-procesuiran live payload,
// uporedi ga sa prethodnim snapshotom, i za svaki novi dogadjaj posalje web push
// svim uredjajima vezanim za taj tim. Snapshot se cuva u live_snapshot da bi
// stateless funkcija imala "prethodno stanje".
import webpush from 'npm:web-push@3.6.7'

const VAPID_PUBLIC_KEY = Deno.env.get('VAPID_PUBLIC_KEY')!
const VAPID_PRIVATE_KEY = Deno.env.get('VAPID_PRIVATE_KEY')!
const PUSH_FN_SECRET = Deno.env.get('PUSH_FN_SECRET') ?? ''
const APP_BASE_URL = Deno.env.get('APP_BASE_URL')!
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

webpush.setVapidDetails('mailto:mladjosq@gmail.com', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)

// Polja koja pratimo za diff (kompaktan snapshot, ne ceo payload).
const STAT_KEYS = [
  'goals', 'assists', 'clean_sheet', 'goals_conceded', 'yellow_cards',
  'red_cards', 'own_goals', 'penalties_saved', 'penalties_missed', 'saves',
  'defensive_contribution', 'minutes', 'fixture_finished_all',
] as const

function rest(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  })
}

function allPlayers(payload: any): any[] {
  return [...(payload.starting_xi || []), ...(payload.bench || [])]
}

function snapshotFrom(payload: any): Record<string, any> {
  const map: Record<string, any> = {}
  for (const p of allPlayers(payload)) {
    const s: Record<string, number> = {}
    for (const k of STAT_KEYS) s[k] = Number(p[k] ?? 0)
    map[p.id] = s
  }
  return map
}

function defconThreshold(position: string): number {
  if (position === 'DEF') return 10
  if (position === 'MID' || position === 'FWD') return 12
  return Infinity
}

function oppShort(p: any): string {
  return p.opponent || String(p.opponent_label || '').split(' ')[0] || 'Opponent'
}

type Ev = { title: string; body: string; tag: string }

// Uporedi prethodni snapshot sa svezim payload-om -> lista dogadjaja.
// Okida se samo na porast brojaca; smanjenja (korekcije statistike) se ignorisu.
function detectLiveEvents(prev: Record<string, any>, payload: any): Ev[] {
  const events: Ev[] = []
  const gw = payload.current_gw
  const entry = payload.entry_id
  const base = `${entry}:${gw}`

  // Team-level, grupisano po klubu (jedna notifikacija za sve moje igrace tog kluba).
  const csLost: Record<string, { opp: string; team: string; names: string[] }> = {}
  const csDrop: Record<string, { opp: string; team: string; names: string[]; conceded: number }> = {}

  for (const p of allPlayers(payload)) {
    const b = prev[p.id]
    if (!b) continue // novi id (ne bi trebalo usred GW-a) - seed cutke
    const who = `${p.name} (${p.team})`

    if (p.goals > b.goals)
      events.push({ title: '⚽ Goal!', body: `${who} scored vs ${oppShort(p)}`, tag: `${base}:goal:${p.id}:${p.goals}` })
    if (p.assists > b.assists)
      events.push({ title: '🅰️ Assist', body: who, tag: `${base}:assist:${p.id}:${p.assists}` })
    if (p.penalties_saved > b.penalties_saved)
      events.push({ title: '🧤 Penalty saved!', body: who, tag: `${base}:pensave:${p.id}:${p.penalties_saved}` })
    if (p.penalties_missed > b.penalties_missed)
      events.push({ title: '❌ Penalty missed', body: who, tag: `${base}:penmiss:${p.id}:${p.penalties_missed}` })
    if (p.own_goals > b.own_goals)
      events.push({ title: '😱 Own goal', body: who, tag: `${base}:og:${p.id}:${p.own_goals}` })
    if (p.yellow_cards > b.yellow_cards)
      events.push({ title: '🟨 Yellow card', body: who, tag: `${base}:yc:${p.id}:${p.yellow_cards}` })
    if (p.red_cards > b.red_cards)
      events.push({ title: '🟥 Red card', body: who, tag: `${base}:rc:${p.id}:${p.red_cards}` })
    if (Math.floor(p.saves / 3) > Math.floor(b.saves / 3))
      events.push({ title: '🧤 Save points', body: `${who} +1 (saves)`, tag: `${base}:saves:${p.id}:${Math.floor(p.saves / 3)}` })

    const thr = defconThreshold(p.position)
    if (b.defensive_contribution < thr && p.defensive_contribution >= thr)
      events.push({ title: '🛡️ Defensive contribution', body: `${who} +2`, tag: `${base}:defcon:${p.id}` })

    const isBack = p.position === 'GK' || p.position === 'DEF'

    // Clean sheet potvrdjen na kraju meca (samo GK/DEF, +4).
    if (isBack && p.fixture_finished_all && !b.fixture_finished_all && p.clean_sheet === 1)
      events.push({ title: '🧤 Clean sheet', body: `${who} +4`, tag: `${base}:cs:${p.id}` })

    // Primljeni golovi dok mec traje i igrac igra.
    if (isBack && p.minutes > 0) {
      const team = p.team
      // Prvi primljeni gol -> izgubljen clean sheet.
      if (!p.fixture_finished_all && b.goals_conceded === 0 && p.goals_conceded > 0) {
        ;(csLost[team] ??= { opp: oppShort(p), team: p.team_name || team, names: [] }).names.push(p.name)
      }
      // Svaki naredni paran gol (2,4,...) -> -1 za GK/DEF.
      if (b.goals_conceded >= 1 && Math.floor(p.goals_conceded / 2) > Math.floor(b.goals_conceded / 2)) {
        const e = (csDrop[team] ??= { opp: oppShort(p), team: p.team_name || team, names: [], conceded: p.goals_conceded })
        e.conceded = p.goals_conceded
        e.names.push(p.name)
      }
    }
  }

  for (const [team, e] of Object.entries(csLost))
    events.push({ title: '🥅 Clean sheet gone', body: `${e.opp} scored - ${e.team} (${e.names.join(', ')})`, tag: `${base}:cslost:${team}` })
  for (const [team, e] of Object.entries(csDrop))
    events.push({ title: '🥅 Goal conceded', body: `${e.opp} scored - ${e.team} -1 (${e.names.join(', ')})`, tag: `${base}:drop:${team}:${e.conceded}` })

  return events
}

async function upsertSnapshot(league: number, entry: number, gw: number, players: any, finalized: boolean) {
  await rest('live_snapshot?on_conflict=league_id,entry_id,gw', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      league_id: league, entry_id: entry, gw, players, finalized,
      updated_at: new Date().toISOString(),
    }),
  })
}

Deno.serve(async (req) => {
  if (PUSH_FN_SECRET && req.headers.get('x-push-secret') !== PUSH_FN_SECRET)
    return new Response('forbidden', { status: 403 })

  // Jedinstveni (league_id, entry_id) koji imaju bar jednu pretplatu.
  const subsList = await (await rest('push_subscriptions?select=league_id,entry_id')).json()
  const entries = new Map<string, { league: number; entry: number }>()
  for (const s of subsList) entries.set(`${s.league_id}:${s.entry_id}`, { league: s.league_id, entry: s.entry_id })

  const summary: any[] = []

  for (const { league, entry } of entries.values()) {
    try {
      const res = await fetch(`${APP_BASE_URL}/api/league/${league}/live/${entry}`)
      if (!res.ok) { summary.push({ entry, skipped: `live ${res.status}` }); continue }
      const payload = await res.json()
      const status = payload.live_status || {}
      const gw = payload.current_gw
      if (!status.has_fixtures_scheduled) { summary.push({ entry, skipped: 'no fixtures' }); continue }

      const snapRows = await (await rest(
        `live_snapshot?select=players,finalized&league_id=eq.${league}&entry_id=eq.${entry}&gw=eq.${gw}`
      )).json()
      const snap = snapRows[0]

      const finalPass = status.all_finished === true && !(snap?.finalized)
      const active = status.live === true
      if (!active && !finalPass) { summary.push({ entry, skipped: 'idle' }); continue }

      const newPlayers = snapshotFrom(payload)

      // Prvi put za ovaj (entry,gw): samo sacuvaj, ne salji (bez backfill praska).
      if (!snap) {
        await upsertSnapshot(league, entry, gw, newPlayers, finalPass)
        summary.push({ entry, seeded: true })
        continue
      }

      const events = detectLiveEvents(snap.players || {}, payload)
      await upsertSnapshot(league, entry, gw, newPlayers, finalPass || snap.finalized === true)

      const sends: any[] = []
      if (events.length) {
        const subs = await (await rest(
          `push_subscriptions?select=id,subscription&league_id=eq.${league}&entry_id=eq.${entry}`
        )).json()
        for (const ev of events) {
          const body = JSON.stringify({ title: ev.title, body: ev.body, tag: ev.tag, data: { url: '/#live' } })
          for (const sub of subs) {
            try {
              const r = await webpush.sendNotification(sub.subscription, body, { urgency: 'high', TTL: 900 })
              sends.push({ status: r?.statusCode ?? 'ok' })
            } catch (err: any) {
              const code = err?.statusCode
              sends.push({ err: code ?? String(err?.message || err).slice(0, 100), detail: String(err?.body || '').slice(0, 140) })
              // 404/410 = pretplata vise ne vazi -> pocisti je
              if (code === 404 || code === 410)
                await rest(`push_subscriptions?id=eq.${sub.id}`, { method: 'DELETE' })
            }
          }
        }
      }
      summary.push({ entry, events: events.length, sends })
    } catch (err) {
      summary.push({ entry, error: String(err).slice(0, 120) })
    }
  }

  return new Response(JSON.stringify({ ok: true, summary }), {
    headers: { 'Content-Type': 'application/json' },
  })
})
