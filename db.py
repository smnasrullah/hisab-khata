"""PostgreSQL access: one connection per request, safe for Supabase's transaction pooler."""
import os

import psycopg
from psycopg.conninfo import conninfo_to_dict
from psycopg.rows import dict_row
from flask import g


def database_url() -> str:
    return os.environ.get('DATABASE_URL', '').strip()


def connect() -> psycopg.Connection:
    url = database_url()
    options = dict(autocommit=True, row_factory=dict_row, connect_timeout=10,
                   prepare_threshold=None)  # the transaction pooler cannot keep prepared statements
    info = conninfo_to_dict(url)
    host = str(info.get('host') or '')
    if 'sslmode' not in info and host not in ('', 'localhost', '127.0.0.1') and not host.startswith('/'):
        options['sslmode'] = 'require'
    return psycopg.connect(url, **options)


def conn() -> psycopg.Connection:
    if 'db' not in g:
        g.db = connect()
    return g.db


def close(_error=None) -> None:
    db = g.pop('db', None)
    if db is not None:
        db.close()


def q(sql, params=()):
    return conn().execute(sql, params)


def rows(sql, params=()) -> list:
    return q(sql, params).fetchall()


def row(sql, params=()):
    return q(sql, params).fetchone()


def val(sql, params=()):
    found = row(sql, params)
    return next(iter(found.values())) if found else None
