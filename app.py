"""Hisab Khata on Vercel: Flask serves the page and the API, Supabase (PostgreSQL) keeps the data.

Settings come from environment variables: DATABASE_URL, SECRET_KEY, SETUP_KEY, APP_TIMEZONE.
Files in public/ are served directly by Vercel's CDN.
"""
import hmac
import json
import logging
import os
import secrets
from datetime import date, datetime, timedelta
from decimal import Decimal

import psycopg
from flask import Flask, Response, redirect, render_template, request, session
from flask.sessions import SecureCookieSessionInterface

import actions
import db
import setup_page
from common import missing_settings, today

logging.basicConfig(level=logging.INFO)
log = logging.getLogger('khata')


class CookieSession(SecureCookieSessionInterface):
    def get_cookie_secure(self, app):
        return request.is_secure or request.headers.get('x-forwarded-proto') == 'https'


app = Flask(__name__, static_folder=None)
app.session_interface = CookieSession()
app.config.update(
    SECRET_KEY=os.environ.get('SECRET_KEY', '').strip() or None,
    SESSION_COOKIE_NAME='hisabkhata',
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE='Lax',
    PERMANENT_SESSION_LIFETIME=timedelta(days=actions.SESSION_DAYS),
    SESSION_REFRESH_EACH_REQUEST=False,
    MAX_CONTENT_LENGTH=200_000,
)
app.teardown_appcontext(db.close)
app.register_blueprint(setup_page.pages)

# changes with every deployment, so browsers pick up new CSS and JavaScript
ASSET_VERSION = os.environ.get('VERCEL_DEPLOYMENT_ID', '1')[-12:]


def jsonable(value):
    if isinstance(value, Decimal):
        return f'{value:f}'
    if isinstance(value, datetime):
        return value.strftime('%Y-%m-%d %H:%M:%S')
    if isinstance(value, date):
        return value.isoformat()
    raise TypeError(type(value).__name__)


def reply(data, status=200) -> Response:
    return Response(json.dumps(data, ensure_ascii=False, default=jsonable), status=status,
                    content_type='application/json; charset=utf-8')


def handle():
    if missing_settings():
        raise actions.Fail('Setup is not finished. Open /setup on this website.', 503)
    if not session.get('csrf'):
        session['csrf'] = secrets.token_hex(32)
        session.permanent = True
    name = request.args.get('a', '')
    post = request.method == 'POST'
    inp = actions.Input({})
    if post:
        sent = request.headers.get('X-CSRF', '')
        if not hmac.compare_digest(session['csrf'].encode(), sent.encode()):
            return reply({'error': 'Session expired. Reload the page.', 'code': 'csrf'}, 403)
        try:
            data = json.loads(request.get_data() or b'{}')
        except (ValueError, RecursionError):
            data = {}
        inp = actions.Input(data if isinstance(data, dict) else {})

    if name == 'me':
        return reply({'user': actions.me(), 'csrf': session['csrf'], 'today': today().isoformat()})
    if name == 'login':
        if not post:
            raise actions.Fail('POST required', 405)
        return reply({'user': actions.login(inp), 'csrf': session['csrf']})

    user = actions.current_user()
    if not user:
        raise actions.Fail('Please log in.', 401)
    if name not in actions.ACTIONS:
        raise actions.Fail('Unknown action.', 404)
    function, needs_post = actions.ACTIONS[name]
    if needs_post and not post:
        raise actions.Fail('POST required', 405)
    result = function(actions.Api(user, inp))
    return result if isinstance(result, Response) else reply(result)


@app.route('/api', methods=['GET', 'POST'])
def api():
    try:
        return handle()
    except actions.Fail as e:
        return reply({'error': e.message}, e.status)
    except psycopg.OperationalError:
        log.exception('database unreachable')
        return reply({'error': 'Cannot reach the database. If your Supabase project is paused, restore it.'}, 503)
    except Exception:
        log.exception('request failed')
        return reply({'error': 'Server error. Check the Vercel logs.'}, 500)


@app.get('/')
def index():
    if missing_settings() or setup_page.needs_account():
        return redirect('/setup')
    return render_template('index.html', v=ASSET_VERSION)


@app.get('/index.html')
def old_address():
    return redirect('/')


@app.after_request
def headers(response):
    response.headers.setdefault('X-Content-Type-Options', 'nosniff')
    response.headers.setdefault('X-Frame-Options', 'SAMEORIGIN')
    response.headers.setdefault('Referrer-Policy', 'same-origin')
    response.headers.setdefault('Cache-Control', 'no-store')
    return response
