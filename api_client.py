"""
FPL Draft API Client
Handles all communication with the draft.premierleague.com API
"""
import requests
from datetime import datetime
from config import Config


class FPLDraftClient:
    def __init__(self):
        self.base_url = Config.API_BASE_URL
        self.session = requests.Session()
        self.session.cookies.update(Config.get_cookies())
        self.session.headers.update({
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
            'Accept': 'application/json',
        })
        
        # Cache for bootstrap data
        self._bootstrap_data = None
        self._gameweek_dates = None
    
    def get_bootstrap_static(self):
        """Get static bootstrap data (players, teams, gameweeks)"""
        if self._bootstrap_data is None:
            response = self.session.get(f'{self.base_url}/bootstrap-static')
            response.raise_for_status()
            self._bootstrap_data = response.json()
        return self._bootstrap_data
    
    def get_league_details(self, league_id):
        """Get league details including standings and entries"""
        response = self.session.get(f'{self.base_url}/league/{league_id}/details')
        response.raise_for_status()
        return response.json()
    
    def get_entry_event(self, entry_id, event_id):
        """Get an entry's (team's) data for a specific gameweek"""
        response = self.session.get(f'{self.base_url}/entry/{entry_id}/event/{event_id}')
        response.raise_for_status()
        return response.json()
    
    def get_entry_history(self, entry_id):
        """Get full history for an entry"""
        response = self.session.get(f'{self.base_url}/entry/{entry_id}/history')
        response.raise_for_status()
        return response.json()
    
    def get_game(self):
        """Get current game state including current gameweek"""
        response = self.session.get(f'{self.base_url}/game')
        response.raise_for_status()
        return response.json()
    
    def get_current_gameweek(self):
        """Get the current gameweek number"""
        game_data = self.get_game()
        return game_data.get('current_event', 1)
    
    def get_gameweek_dates(self):
        """Get mapping of gameweek to month"""
        if self._gameweek_dates is None:
            bootstrap = self.get_bootstrap_static()
            events_container = bootstrap.get('events', {})
            
            # Events is a dict with 'data' containing the list
            if isinstance(events_container, dict):
                events = events_container.get('data', [])
            else:
                events = events_container if isinstance(events_container, list) else []
            
            self._gameweek_dates = {}
            for event in events:
                gw_id = event.get('id')
                deadline = event.get('deadline_time')
                if gw_id and deadline:
                    try:
                        dt = datetime.fromisoformat(deadline.replace('Z', '+00:00'))
                        self._gameweek_dates[gw_id] = {
                            'month': dt.strftime('%B'),
                            'month_num': dt.month,
                            'year': dt.year,
                            'date': dt
                        }
                    except (ValueError, TypeError):
                        pass
        return self._gameweek_dates
    
    def get_players_map(self):
        """Get a mapping of player_id to player info"""
        bootstrap = self.get_bootstrap_static()
        elements = bootstrap.get('elements', [])
        return {p['id']: p for p in elements}
    
    def get_teams_map(self):
        """Get a mapping of team_id to team info"""
        bootstrap = self.get_bootstrap_static()
        teams = bootstrap.get('teams', [])
        return {t['id']: t for t in teams}
    
    def get_event_live(self, event_id):
        """Get live points for all players in a specific gameweek"""
        response = self.session.get(f'{self.base_url}/event/{event_id}/live')
        response.raise_for_status()
        return response.json()
    
    def get_element_status(self):
        """Get ownership status of all players in draft leagues"""
        response = self.session.get(f'{self.base_url}/bootstrap-static')
        response.raise_for_status()
        return response.json().get('element_status', [])
    
    def get_fixtures(self):
        """Get all fixtures for the season (uses main FPL API, not draft API)"""
        # Fixtures endpoint is only on the main FPL API, not the draft API
        response = self.session.get('https://fantasy.premierleague.com/api/fixtures/')
        response.raise_for_status()
        return response.json()
    
    def get_fpl_bootstrap(self):
        """Get bootstrap data from main FPL API (has ep_next for predictions)"""
        response = self.session.get('https://fantasy.premierleague.com/api/bootstrap-static/')
        response.raise_for_status()
        return response.json()
    
    def get_expected_points_map(self):
        """Get mapping of player_id to expected points (ep_next) from main FPL API"""
        fpl_data = self.get_fpl_bootstrap()
        elements = fpl_data.get('elements', [])
        # Map by web_name since IDs might differ between draft and main FPL
        return {p['id']: {
            'ep_next': float(p.get('ep_next') or 0),
            'ep_this': float(p.get('ep_this') or 0),
            'web_name': p.get('web_name', ''),
            'form': float(p.get('form') or 0),
            'news': p.get('news', ''),
            'chance_of_playing': p.get('chance_of_playing_next_round')
        } for p in elements}
    
    def get_all_players_ep(self):
        """Get all players with expected points for predictions"""
        fpl_data = self.get_fpl_bootstrap()
        elements = fpl_data.get('elements', [])
        teams = {t['id']: t for t in fpl_data.get('teams', [])}
        positions = {1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD'}
        
        players = []
        for p in elements:
            ep_next = float(p.get('ep_next') or 0)
            team_info = teams.get(p.get('team'), {})
            
            players.append({
                'id': p['id'],
                'name': p.get('web_name', ''),
                'full_name': f"{p.get('first_name', '')} {p.get('second_name', '')}".strip(),
                'team': team_info.get('short_name', ''),
                'team_name': team_info.get('name', ''),
                'position': positions.get(p.get('element_type'), ''),
                'ep_next': ep_next,
                'form': float(p.get('form') or 0),
                'news': p.get('news', ''),
                'chance_of_playing': p.get('chance_of_playing_next_round'),
                'total_points': p.get('total_points', 0)
            })
        
        return sorted(players, key=lambda x: x['ep_next'], reverse=True)


class LeagueDataProcessor:
    """Processes league data for display and analysis"""
    
    def __init__(self, client: FPLDraftClient):
        self.client = client
    
    def get_league_standings(self, league_id):
        """Get processed league standings"""
        league_data = self.client.get_league_details(league_id)
        standings = league_data.get('standings', [])
        league_entries = league_data.get('league_entries', [])
        
        # Create entry lookup
        entry_lookup = {e['id']: e for e in league_entries}
        
        processed = []
        for idx, standing in enumerate(standings):
            entry_id = standing.get('league_entry')
            entry_info = entry_lookup.get(entry_id, {})
            
            # Determine rank movement
            last_rank = standing.get('last_rank', idx + 1)
            current_rank = standing.get('rank', idx + 1)
            
            if last_rank > current_rank:
                movement = 'up'
            elif last_rank < current_rank:
                movement = 'down'
            else:
                movement = 'same'
            
            processed.append({
                'rank': current_rank,
                'movement': movement,
                'entry_id': entry_info.get('entry_id', entry_id),
                'entry_name': entry_info.get('entry_name', 'Unknown'),
                'player_name': entry_info.get('player_first_name', '') + ' ' + entry_info.get('player_last_name', ''),
                'short_name': entry_info.get('short_name', ''),
                'gw_points': standing.get('event_total', 0),
                'total_points': standing.get('total', 0),
                'matches_won': standing.get('matches_won', 0),
                'matches_drawn': standing.get('matches_drawn', 0),
                'matches_lost': standing.get('matches_lost', 0),
                'points_for': standing.get('points_for', 0),
                'points_against': standing.get('points_against', 0),
            })
        
        return sorted(processed, key=lambda x: x['rank'])
    
    def get_monthly_points(self, league_id):
        """Calculate points per month for all managers"""
        league_data = self.client.get_league_details(league_id)
        league_entries = league_data.get('league_entries', [])
        gw_dates = self.client.get_gameweek_dates()
        current_gw = self.client.get_current_gameweek()
        
        # Pre-calculate total GWs per month and played GWs per month
        month_gw_totals = {}
        month_gw_played = {}
        for gw_id, info in gw_dates.items():
            month_key = f"{info['year']}-{info['month_num']:02d}"
            if month_key not in month_gw_totals:
                month_gw_totals[month_key] = 0
                month_gw_played[month_key] = 0
            month_gw_totals[month_key] += 1
            if gw_id <= current_gw:
                month_gw_played[month_key] += 1
        
        # Initialize monthly data structure
        monthly_data = {}
        
        for entry in league_entries:
            entry_id = entry.get('entry_id')
            entry_name = entry.get('entry_name', 'Unknown')
            player_name = f"{entry.get('player_first_name', '')} {entry.get('player_last_name', '')}".strip()
            
            if not entry_id:
                continue
            
            try:
                history = self.client.get_entry_history(entry_id)
                history_data = history.get('history', [])
                
                for gw_data in history_data:
                    gw = gw_data.get('event')
                    points = gw_data.get('points', 0)
                    
                    if gw and gw in gw_dates:
                        month_info = gw_dates[gw]
                        month_key = f"{month_info['year']}-{month_info['month_num']:02d}"
                        month_name = f"{month_info['month']} {month_info['year']}"
                        
                        if month_key not in monthly_data:
                            monthly_data[month_key] = {
                                'month_name': month_name,
                                'month_key': month_key,
                                'entries': {}
                            }
                        
                        if entry_id not in monthly_data[month_key]['entries']:
                            monthly_data[month_key]['entries'][entry_id] = {
                                'entry_id': entry_id,
                                'entry_name': entry_name,
                                'player_name': player_name,
                                'total_points': 0,
                                'gameweeks': []
                            }
                        
                        monthly_data[month_key]['entries'][entry_id]['total_points'] += points
                        monthly_data[month_key]['entries'][entry_id]['gameweeks'].append({
                            'gw': gw,
                            'points': points
                        })
            except Exception as e:
                print(f"Error fetching history for entry {entry_id}: {e}")
                continue
        
        # Process and sort monthly data
        result = []
        for month_key in sorted(monthly_data.keys()):
            month_info = monthly_data[month_key]
            entries_list = list(month_info['entries'].values())
            entries_sorted = sorted(entries_list, key=lambda x: x['total_points'], reverse=True)
            
            # Add rank
            for idx, entry in enumerate(entries_sorted):
                entry['rank'] = idx + 1
            
            result.append({
                'month_name': month_info['month_name'],
                'month_key': month_key,
                'entries': entries_sorted,
                'winner': entries_sorted[0] if entries_sorted else None,
                'total_gws': month_gw_totals.get(month_key, 0),
                'played_gws': month_gw_played.get(month_key, 0)
            })
        
        return result
    
    def get_league_info(self, league_id):
        """Get basic league info"""
        league_data = self.client.get_league_details(league_id)
        league_info = league_data.get('league', {})
        return {
            'name': league_info.get('name', 'Unknown League'),
            'id': league_id
        }
    
    def get_bench_points(self, league_id):
        """Calculate bench points for all managers across all gameweeks"""
        league_data = self.client.get_league_details(league_id)
        league_entries = league_data.get('league_entries', [])
        current_gw = self.client.get_current_gameweek()
        players_map = self.client.get_players_map()
        
        # Cache live event data for each gameweek (to avoid re-fetching for each entry)
        live_data_cache = {}
        
        def get_player_points(player_id, gw):
            """Get points for a player in a specific gameweek from live data"""
            if gw not in live_data_cache:
                try:
                    live_data = self.client.get_event_live(gw)
                    elements = live_data.get('elements', [])
                    
                    # Handle both list and dict formats
                    if isinstance(elements, list):
                        live_data_cache[gw] = {e.get('id'): e.get('stats', {}).get('total_points', 0) for e in elements}
                    elif isinstance(elements, dict):
                        live_data_cache[gw] = {int(k): v.get('stats', {}).get('total_points', 0) for k, v in elements.items()}
                    else:
                        live_data_cache[gw] = {}
                except Exception as e:
                    print(f"Error fetching live data for GW {gw}: {e}")
                    live_data_cache[gw] = {}
            return live_data_cache[gw].get(player_id, 0)
        
        results = []
        
        for entry in league_entries:
            entry_id = entry.get('entry_id')
            entry_name = entry.get('entry_name', 'Unknown')
            player_name = f"{entry.get('player_first_name', '')} {entry.get('player_last_name', '')}".strip()
            
            if not entry_id:
                continue
            
            entry_data = {
                'entry_id': entry_id,
                'entry_name': entry_name,
                'player_name': player_name,
                'total_bench_points': 0,
                'gameweeks': [],
                'worst_gw': None,
                'worst_gw_points': 0
            }
            
            for gw in range(1, current_gw + 1):
                try:
                    event_data = self.client.get_entry_event(entry_id, gw)
                    picks = event_data.get('picks', [])
                    
                    gw_bench_points = 0
                    bench_players = []
                    
                    for pick in picks:
                        position = pick.get('position', 0)
                        # Positions 12-15 are bench (12=first sub, 13=second sub, etc.)
                        if position >= 12:
                            player_id = pick.get('element')
                            points = get_player_points(player_id, gw)
                            player_info = players_map.get(player_id, {})
                            player_name_display = player_info.get('web_name', f'Player {player_id}')
                            
                            gw_bench_points += points
                            bench_players.append({
                                'name': player_name_display,
                                'points': points
                            })
                    
                    entry_data['total_bench_points'] += gw_bench_points
                    entry_data['gameweeks'].append({
                        'gw': gw,
                        'bench_points': gw_bench_points,
                        'players': bench_players
                    })
                    
                    if gw_bench_points > entry_data['worst_gw_points']:
                        entry_data['worst_gw_points'] = gw_bench_points
                        entry_data['worst_gw'] = gw
                        
                except Exception as e:
                    print(f"Error fetching GW {gw} for entry {entry_id}: {e}")
                    continue
            
            # Calculate average
            played_gws = len(entry_data['gameweeks'])
            entry_data['avg_bench_points'] = round(entry_data['total_bench_points'] / played_gws, 1) if played_gws > 0 else 0
            
            results.append(entry_data)
        
        # Sort by total bench points (most wasted first)
        results = sorted(results, key=lambda x: x['total_bench_points'], reverse=True)
        
        # Add rank
        for idx, entry in enumerate(results):
            entry['rank'] = idx + 1
        
        return {
            'current_gw': current_gw,
            'entries': results
        }
    
    def get_in_form_players(self, num_gws=5, top_n=10):
        """Get the top players based on form over recent gameweeks"""
        current_gw = self.client.get_current_gameweek()
        players_map = self.client.get_players_map()
        teams_map = self.client.get_teams_map()
        
        # Determine GW range (last num_gws gameweeks)
        start_gw = max(1, current_gw - num_gws + 1)
        gw_range = list(range(start_gw, current_gw + 1))
        
        # Collect points for each player across the GW range
        player_points = {}
        
        for gw in gw_range:
            try:
                live_data = self.client.get_event_live(gw)
                elements = live_data.get('elements', {})
                
                for player_id_str, player_data in elements.items():
                    player_id = int(player_id_str)
                    points = player_data.get('stats', {}).get('total_points', 0)
                    
                    if player_id not in player_points:
                        player_points[player_id] = {
                            'gw_points': {},
                            'total': 0
                        }
                    
                    player_points[player_id]['gw_points'][gw] = points
                    player_points[player_id]['total'] += points
                    
            except Exception as e:
                print(f"Error fetching live data for GW {gw}: {e}")
                continue
        
        # Build result list with player info
        results = []
        for player_id, data in player_points.items():
            player_info = players_map.get(player_id, {})
            team_info = teams_map.get(player_info.get('team'), {})
            
            # Build GW breakdown
            gw_breakdown = []
            for gw in gw_range:
                gw_breakdown.append({
                    'gw': gw,
                    'points': data['gw_points'].get(gw, 0)
                })
            
            results.append({
                'player_id': player_id,
                'name': player_info.get('web_name', f'Player {player_id}'),
                'full_name': f"{player_info.get('first_name', '')} {player_info.get('second_name', '')}".strip(),
                'team': team_info.get('short_name', ''),
                'position': self._get_position_name(player_info.get('element_type', 0)),
                'total_points': data['total'],
                'gameweeks': gw_breakdown
            })
        
        # Sort by total points and take top N
        results = sorted(results, key=lambda x: x['total_points'], reverse=True)[:top_n]
        
        # Add rank
        for idx, player in enumerate(results):
            player['rank'] = idx + 1
        
        return {
            'current_gw': current_gw,
            'gw_range': gw_range,
            'players': results
        }
    
    def _get_position_name(self, element_type):
        """Convert element_type to position name"""
        positions = {1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD'}
        return positions.get(element_type, '')
    
    def get_fixture_difficulty(self, num_gws=3):
        """Get fixture difficulty ratings for all teams for upcoming gameweeks"""
        current_gw = self.client.get_current_gameweek()
        teams_map = self.client.get_teams_map()
        fixtures = self.client.get_fixtures()
        
        # Get upcoming gameweeks
        upcoming_gws = list(range(current_gw + 1, current_gw + num_gws + 1))
        
        # Build team fixtures
        team_fixtures = {team_id: {'team': team_info, 'fixtures': []} for team_id, team_info in teams_map.items()}
        
        for fixture in fixtures:
            gw = fixture.get('event')
            if gw not in upcoming_gws:
                continue
            
            home_team = fixture.get('team_h')
            away_team = fixture.get('team_a')
            home_diff = fixture.get('team_h_difficulty', 3)
            away_diff = fixture.get('team_a_difficulty', 3)
            
            # Add fixture for home team
            if home_team in team_fixtures:
                away_team_info = teams_map.get(away_team, {})
                team_fixtures[home_team]['fixtures'].append({
                    'gw': gw,
                    'opponent': away_team_info.get('short_name', '???'),
                    'opponent_full': away_team_info.get('name', 'Unknown'),
                    'is_home': True,
                    'difficulty': home_diff
                })
            
            # Add fixture for away team
            if away_team in team_fixtures:
                home_team_info = teams_map.get(home_team, {})
                team_fixtures[away_team]['fixtures'].append({
                    'gw': gw,
                    'opponent': home_team_info.get('short_name', '???'),
                    'opponent_full': home_team_info.get('name', 'Unknown'),
                    'is_home': False,
                    'difficulty': away_diff
                })
        
        # Calculate average difficulty and build result
        results = []
        for team_id, data in team_fixtures.items():
            team_info = data['team']
            fixtures_list = sorted(data['fixtures'], key=lambda x: x['gw'])
            
            # Calculate average difficulty
            if fixtures_list:
                avg_diff = sum(f['difficulty'] for f in fixtures_list) / len(fixtures_list)
            else:
                avg_diff = 3
            
            results.append({
                'team_id': team_id,
                'team_name': team_info.get('name', 'Unknown'),
                'team_short': team_info.get('short_name', '???'),
                'fixtures': fixtures_list,
                'avg_difficulty': round(avg_diff, 2)
            })
        
        # Sort by average difficulty (easiest first)
        results = sorted(results, key=lambda x: x['avg_difficulty'])
        
        # Add rank
        for idx, team in enumerate(results):
            team['rank'] = idx + 1
        
        return {
            'current_gw': current_gw,
            'upcoming_gws': upcoming_gws,
            'teams': results
        }
    
    def get_predictions(self, league_id):
        """Get predicted points for next gameweek for all managers"""
        league_data = self.client.get_league_details(league_id)
        league_entries = league_data.get('league_entries', [])
        current_gw = self.client.get_current_gameweek()
        next_gw = current_gw + 1
        
        # Get player data from both APIs
        draft_players = self.client.get_players_map()
        teams_map = self.client.get_teams_map()
        
        # Get expected points from main FPL API
        try:
            fpl_ep_map = self.client.get_expected_points_map()
        except Exception as e:
            print(f"Error fetching FPL expected points: {e}")
            fpl_ep_map = {}
        
        # Build name-to-ep mapping for cross-referencing
        name_to_ep = {}
        for pid, data in fpl_ep_map.items():
            name = data['web_name'].lower()
            name_to_ep[name] = data
        
        results = []
        
        for entry in league_entries:
            entry_id = entry.get('entry_id')
            entry_name = entry.get('entry_name', 'Unknown')
            player_name = f"{entry.get('player_first_name', '')} {entry.get('player_last_name', '')}".strip()
            
            if not entry_id:
                continue
            
            try:
                # Get last known lineup (current GW)
                event_data = self.client.get_entry_event(entry_id, current_gw)
                picks = event_data.get('picks', [])
                
                starting_xi = []
                bench = []
                starting_total = 0
                bench_total = 0
                flagged_players = []
                
                for pick in picks:
                    player_id = pick.get('element')
                    position = pick.get('position', 0)
                    player_info = draft_players.get(player_id, {})
                    player_web_name = player_info.get('web_name', f'Player {player_id}')
                    team_info = teams_map.get(player_info.get('team'), {})
                    
                    # Try to get expected points by matching player name
                    ep_data = name_to_ep.get(player_web_name.lower(), {})
                    ep_next = ep_data.get('ep_next', 0)
                    chance = ep_data.get('chance_of_playing')
                    news = ep_data.get('news', '')
                    
                    player_data = {
                        'id': player_id,
                        'name': player_web_name,
                        'team': team_info.get('short_name', ''),
                        'position': self._get_position_name(player_info.get('element_type', 0)),
                        'ep_next': ep_next,
                        'chance_of_playing': chance,
                        'news': news,
                        'slot': position
                    }
                    
                    if position <= 11:
                        starting_xi.append(player_data)
                        starting_total += ep_next
                    else:
                        bench.append(player_data)
                        bench_total += ep_next
                        # Flag bench players with high expected points
                        if ep_next >= 4:
                            flagged_players.append(player_data)
                
                # Sort starting XI by position slot
                starting_xi = sorted(starting_xi, key=lambda x: x['slot'])
                bench = sorted(bench, key=lambda x: x['slot'])
                
                results.append({
                    'entry_id': entry_id,
                    'entry_name': entry_name,
                    'player_name': player_name,
                    'predicted_points': round(starting_total, 1),
                    'bench_points': round(bench_total, 1),
                    'starting_xi': starting_xi,
                    'bench': bench,
                    'flagged_bench': flagged_players
                })
                
            except Exception as e:
                print(f"Error fetching predictions for entry {entry_id}: {e}")
                continue
        
        # Sort by predicted points
        results = sorted(results, key=lambda x: x['predicted_points'], reverse=True)
        
        # Add rank
        for idx, entry in enumerate(results):
            entry['rank'] = idx + 1
        
        return {
            'current_gw': current_gw,
            'next_gw': next_gw,
            'entries': results
        }

