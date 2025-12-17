import os
from dotenv import load_dotenv

load_dotenv()

class Config:
    LEAGUE_ID = os.getenv('LEAGUE_ID', '20295')  # Default to your league
    PL_PROFILE = os.getenv('PL_PROFILE')
    
    # FPL Draft API Base URL
    API_BASE_URL = 'https://draft.premierleague.com/api'
    
    @classmethod
    def get_cookies(cls):
        """Returns cookies dict for authenticated requests"""
        if cls.PL_PROFILE:
            return {'pl_profile': cls.PL_PROFILE}
        return {}
    
    @classmethod
    def is_configured(cls):
        """Check if required configuration is set"""
        return bool(cls.LEAGUE_ID)

