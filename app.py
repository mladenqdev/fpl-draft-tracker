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

