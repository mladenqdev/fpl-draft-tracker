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

