"""
FPL Draft Tracker - Flask Application
"""
from flask import Flask, render_template, jsonify, request
from api_client import FPLDraftClient, LeagueDataProcessor
from config import Config

app = Flask(__name__)

# Initialize client and processor
client = FPLDraftClient()
processor = LeagueDataProcessor(client)


@app.route('/')
def index():
    """Main page"""
    return render_template('index.html')


@app.route('/api/config')
def get_config():
    """Get app configuration status"""
    return jsonify({
        'configured': Config.is_configured(),
        'league_id': Config.LEAGUE_ID
    })


@app.route('/api/league/<league_id>/info')
def get_league_info(league_id):
    """Get league basic info"""
    try:
        info = processor.get_league_info(league_id)
        return jsonify(info)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/league/<league_id>/standings')
def get_standings(league_id):
    """Get league standings"""
    try:
        standings = processor.get_league_standings(league_id)
        return jsonify(standings)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/league/<league_id>/monthly')
def get_monthly_stats(league_id):
    """Get monthly points breakdown"""
    try:
        monthly = processor.get_monthly_points(league_id)
        return jsonify(monthly)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/gameweek/current')
def get_current_gw():
    """Get current gameweek"""
    try:
        gw = client.get_current_gameweek()
        return jsonify({'current_gameweek': gw})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/league/<league_id>/bench')
def get_bench_stats(league_id):
    """Get bench points statistics for all managers"""
    try:
        bench_data = processor.get_bench_points(league_id)
        return jsonify(bench_data)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/players/in-form')
def get_in_form_players():
    """Get top in-form players based on recent gameweeks"""
    try:
        num_gws = request.args.get('gws', 5, type=int)
        top_n = request.args.get('top', 10, type=int)
        data = processor.get_in_form_players(num_gws=num_gws, top_n=top_n)
        return jsonify(data)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/fixtures/difficulty')
def get_fixture_difficulty():
    """Get fixture difficulty ratings for upcoming gameweeks"""
    try:
        num_gws = request.args.get('gws', 3, type=int)
        data = processor.get_fixture_difficulty(num_gws=num_gws)
        return jsonify(data)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/league/<league_id>/predictions')
def get_predictions(league_id):
    """Get predicted points for next gameweek for all managers"""
    try:
        data = processor.get_predictions(league_id)
        return jsonify(data)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/players/expected-points')
def get_players_expected_points():
    """Get all players with expected points for next gameweek"""
    try:
        players = client.get_all_players_ep()
        current_gw = client.get_current_gameweek()
        return jsonify({
            'current_gw': current_gw,
            'next_gw': current_gw + 1,
            'players': players
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/debug/event/<int:event_id>/live')
def debug_live_event(event_id):
    """Debug endpoint to check live event data structure"""
    try:
        data = client.get_event_live(event_id)
        return jsonify(data)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/debug/fixtures')
def debug_fixtures():
    """Debug endpoint to check fixtures data structure"""
    try:
        data = client.get_fixtures()
        return jsonify(data)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/debug/entry/<int:entry_id>/event/<int:event_id>')
def debug_entry_event(entry_id, event_id):
    """Debug endpoint to check entry event data structure"""
    try:
        data = client.get_entry_event(entry_id, event_id)
        # Add summary info
        picks = data.get('picks', [])
        positions = [p.get('position') for p in picks]
        data['_debug'] = {
            'total_picks': len(picks),
            'positions': positions,
            'bench_picks': [p for p in picks if p.get('position', 0) >= 12]
        }
        return jsonify(data)
    except Exception as e:
        return jsonify({'error': str(e)}), 500


if __name__ == '__main__':
    import os
    
    print("\n" + "="*60)
    print("FPL Draft Tracker")
    print("="*60)
    
    if not Config.is_configured():
        print("\n⚠️  No league configured!")
        print("Create a .env file with your LEAGUE_ID")
        print("See README.md for instructions")
    else:
        print(f"\n✓ Configured for League ID: {Config.LEAGUE_ID}")
    
    # Use PORT env var for production (Render, Railway, etc.)
    port = int(os.environ.get('PORT', 5050))
    debug = os.environ.get('FLASK_DEBUG', 'true').lower() == 'true'
    
    print(f"\nStarting server at http://localhost:{port}")
    print("="*60 + "\n")
    
    app.run(debug=debug, port=port, host='0.0.0.0')

