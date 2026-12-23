"""/setup: creates the tables and the first account. Replaces the old install page.

It is locked by the SETUP_KEY environment variable and closes itself once an account exists.
To reset a forgotten password, add the environment variable RESET_PASSWORD=1, redeploy, open /setup,
and remove the variable afterwards.
"""
import hmac
import logging
import os
import re
import secrets
from datetime import timedelta
from pathlib import Path

import psycopg
from flask import Blueprint, render_template, request, session

import db
from common import client_ip, hash_password, missing_settings, now

pages = Blueprint('setup', __name__)
log = logging.getLogger('khata')

CATEGORIES = [('Food & Groceries', '#2f8f5b'), ('Transport', '#2b6cb0'), ('House Rent', '#a3182b'),
              ('Utility Bills', '#c58a12'), ('Medical', '#d1495b'), ('Education', '#6b4fa0'),
              ('Shopping', '#c2571a'), ('Family', '#0f8b8d'), ('Others', '#64748b')]
SOURCES = [('Salary', '#0f766e'), ('Business', '#2b6cb0'), ('Freelance', '#6b4fa0'),
           ('Rent received', '#c58a12'), ('Family / Gift', '#d1495b'), ('Other income', '#64748b')]

_has_account = False  # remembered per server instance to avoid a query on every page view


def account_exists() -> bool:
    global _has_account
    if _has_account:
        return True
    try:
        _has_account = db.val('SELECT 1 FROM users LIMIT 1') is not None
    except psycopg.errors.UndefinedTable:
        return False
    return _has_account


def needs_account() -> bool:
    try:
        return not account_exists()
    except psycopg.Error:
        log.exception('could not check for an account')
        return False  # show the site; the API will report the database problem


def database_hint(error: Exception) -> str:
    """Say what to fix. The raw error text is only logged, because it can contain parts of the password."""
    url, message = db.database_url(), str(error)
    if 'YOUR-PASSWORD' in url:
        return 'DATABASE_URL still contains [YOUR-PASSWORD]. Replace it, brackets included, with your database password.'
    if re.search(r'@db\.[a-z0-9]+\.supabase\.co', url):
        return 'DATABASE_URL is the direct connection, which Vercel cannot reach. Copy the Transaction pooler address (port 6543) from Supabase.'
    if 'password authentication failed' in message:
        return 'The database password in DATABASE_URL is wrong.'
    if 'Tenant or user not found' in message or 'ENOTFOUND' in message:
        return 'Supabase did not recognise the user in DATABASE_URL. Copy the Transaction pooler address again.'
    if isinstance(error, (psycopg.OperationalError, psycopg.ProgrammingError)):
        return ('Could not connect to the database. Copy the Transaction pooler address again, use a password with only '
                'letters and numbers, and check that the Supabase project is not paused.')
    return 'Database setup failed. Open the Vercel logs for the details.'


def check_setup_key(sent: str) -> None:
    expected = os.environ.get('SETUP_KEY', '').strip()
    if len(expected) < 8:
        raise ValueError('Add a SETUP_KEY environment variable (at least 8 characters) in Vercel, then redeploy.')
    if not hmac.compare_digest(expected.encode(), sent.strip().encode()):
        raise ValueError('Setup key is wrong.')


def check_password(password: str) -> None:
    if len(password.encode()) < 8:
        raise ValueError('Password must be at least 8 characters.')
    if len(password) > 1000:
        raise ValueError('Password is too long.')


def create_account(form) -> None:
    check_setup_key(form.get('setup_key', ''))
    name = form.get('name', '').replace('\x00', '').strip()[:100]
    email = form.get('email', '').replace('\x00', '').strip().lower()[:190]
    password = form.get('password', '')
    if not name:
        raise ValueError('Enter your name.')
    if not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+', email):
        raise ValueError('Enter a valid email address.')
    check_password(password)
    conn = db.conn()
    with conn.transaction():
        conn.execute('SELECT pg_advisory_xact_lock(727001)')  # two clicks must not make two accounts
        conn.execute((Path(__file__).parent / 'schema.sql').read_text(encoding='utf-8'))
        if db.val('SELECT COUNT(*) FROM users'):
            raise ValueError('This database already has an account.')
        uid = db.val('INSERT INTO users (name,email,password_hash) VALUES (%s,%s,%s) RETURNING id',
                     (name, email, hash_password(password)))
        for n, c in CATEGORIES:
            db.q('INSERT INTO categories (user_id,name,color) VALUES (%s,%s,%s)', (uid, n, c))
        for n, c in SOURCES:
            db.q('INSERT INTO income_sources (user_id,name,color) VALUES (%s,%s,%s)', (uid, n, c))
        db.q('INSERT INTO balance_settings (user_id,opening,start_ym) VALUES (%s,0,NULL)', (uid,))


def reset_password(form) -> None:
    ip = client_ip(request)
    db.q('DELETE FROM login_attempts WHERE attempted_at<%s', (now() - timedelta(seconds=900),))
    if db.val('SELECT COUNT(*) FROM login_attempts WHERE ip=%s', (ip,)) >= 8:
        raise ValueError('Too many attempts. Try again in 15 minutes.')
    try:
        check_setup_key(form.get('setup_key', ''))
    except ValueError:
        db.q('INSERT INTO login_attempts (ip,attempted_at) VALUES (%s,%s)', (ip, now()))
        raise
    password = form.get('password', '')
    check_password(password)
    email = form.get('email', '').strip().lower()
    uid = db.val('SELECT id FROM users WHERE email=%s', (email,))
    if not uid:
        raise ValueError('No account has this email address.')
    with db.conn().transaction():
        db.q('UPDATE users SET password_hash=%s WHERE id=%s', (hash_password(password), uid))
        db.q('DELETE FROM auth_sessions WHERE user_id=%s', (uid,))
        db.q('DELETE FROM login_attempts')


@pages.route('/setup', methods=['GET', 'POST'])
def setup():
    view = {'missing': missing_settings(), 'error': '', 'mode': 'create', 'form': request.form}
    if view['missing']:
        view['mode'] = 'missing'
        return render_template('setup.html', **view)
    if not session.get('csrf'):
        session['csrf'] = secrets.token_hex(32)
        session.permanent = True
    view['csrf'] = session['csrf']
    resetting = os.environ.get('RESET_PASSWORD', '').strip() == '1'
    try:
        if account_exists():
            view['mode'] = 'reset' if resetting else 'done'
        if request.method == 'POST' and view['mode'] != 'done':
            if not hmac.compare_digest(session['csrf'].encode(), request.form.get('csrf', '').encode()):
                raise ValueError('Page expired. Reload and try again.')
            if view['mode'] == 'reset':
                reset_password(request.form)
                view['mode'] = 'reset_done'
            else:
                create_account(request.form)
                view['mode'] = 'created'
    except ValueError as e:
        view['error'] = str(e)
    except psycopg.Error as e:
        log.exception('setup: database problem')
        view['error'] = database_hint(e)
    return render_template('setup.html', **view)
