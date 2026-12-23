"""Settings, time and password helpers shared by the API and the setup page."""
import os
from datetime import datetime
from zoneinfo import ZoneInfo

from werkzeug.security import check_password_hash, generate_password_hash

DEFAULT_TIMEZONE = 'Asia/Dhaka'


def timezone() -> ZoneInfo:
    try:
        return ZoneInfo(os.environ.get('APP_TIMEZONE', '').strip() or DEFAULT_TIMEZONE)
    except Exception:
        return ZoneInfo(DEFAULT_TIMEZONE)


def now() -> datetime:
    """Local wall-clock time. Vercel servers run in UTC, so never use datetime.now() directly."""
    return datetime.now(timezone()).replace(tzinfo=None, microsecond=0)


def today():
    return now().date()


def missing_settings() -> list:
    return [name for name in ('DATABASE_URL', 'SECRET_KEY') if not os.environ.get(name, '').strip()]


def hash_password(password: str) -> str:
    return generate_password_hash(password, method='pbkdf2:sha256:600000')


def password_matches(stored: str, password: str) -> bool:
    return len(password) <= 1000 and check_password_hash(stored, password)


def client_ip(request) -> str:
    # Vercel sets x-real-ip itself; locally there is no such header
    return (request.headers.get('x-real-ip') or request.remote_addr or '')[:45]
