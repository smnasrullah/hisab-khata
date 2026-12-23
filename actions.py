"""Every API action of Hisab Khata. The browser sends ?a=<name>; replies keep the same shape for every page."""
import csv
import hashlib
import io
import logging
import re
import secrets
from calendar import monthrange
from datetime import date, timedelta
from decimal import Decimal

from flask import Response, request, session

import db
from common import client_ip, hash_password, now, password_matches, today

METHODS = ('cash', 'bkash', 'nagad', 'card', 'bank', 'other')
GREY = '#64748b'
SESSION_DAYS = 7


class Fail(Exception):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.message, self.status = message, status


# ---------- reading input ----------

def text(value) -> str:
    """Form values arrive as strings or numbers."""
    if value is None or value is False or isinstance(value, (dict, list)):
        return ''
    if value is True:
        return '1'
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    # PostgreSQL rejects NUL bytes and broken surrogate characters
    return str(value).replace('\x00', '').encode('utf-8', 'replace').decode('utf-8')


def integer(value) -> int:
    match = re.match(r'\s*(-?[0-9]{1,10})', text(value))
    number = int(match.group(1)) if match else 0
    return number if -2 ** 31 <= number < 2 ** 31 else 0


def truthy(value) -> bool:
    return value not in (None, False, 0, '', '0') and value != [] and value != {}


class Input:
    def __init__(self, data: dict):
        self.data = data

    def get(self, key):
        return self.data.get(key)

    def int(self, key) -> int:
        return integer(self.data.get(key))

    def str(self, key: str, limit: int, required: bool = False) -> str:
        value = text(self.data.get(key)).strip(' \t\n\r\x0b')
        if required and value == '':
            raise Fail(f'Fill in: {key}')
        return value[:limit]

    def money(self, key: str, allow_zero: bool = False) -> Decimal:
        value = text(self.data.get(key)).strip().replace(',', '')
        value = value.translate(str.maketrans('০১২৩৪৫৬৭৮৯', '0123456789'))
        if value == '' and allow_zero:
            value = '0'
        if not re.fullmatch(r'[0-9]{1,9}(\.[0-9]{1,2})?', value) or (not allow_zero and Decimal(value) <= 0):
            raise Fail('Enter a valid amount.')
        return Decimal(value)  # keeps what was typed ("20", not "20.00") for the change history

    def method(self) -> str:
        return self.data.get('method') if self.data.get('method') in METHODS else 'cash'

    def color(self) -> str:
        value = text(self.data.get('color'))
        return value if re.fullmatch(r'#[0-9a-fA-F]{6}', value) else GREY

    def key(self):
        """Idempotency key: a repeated auto save must not create a second entry."""
        value = text(self.data.get('key'))
        return value if re.fullmatch(r'[a-z0-9]{8,40}', value) else None


def date_in(value: str) -> date:
    if re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
        try:
            found = date.fromisoformat(value)
            if found.year >= 1000:
                return found
        except ValueError:
            pass
    raise Fail('Enter a valid date.')


def ym_in(value: str) -> str:
    if not re.fullmatch(r'(19|20)[0-9][0-9]-(0[1-9]|1[0-2])', value):
        raise Fail('Invalid month.')
    return value


def range_of(ym: str):
    year, month = int(ym[:4]), int(ym[5:7])
    return date(year, month, 1), date(year, month, monthrange(year, month)[1])


def shift_month(ym: str, months: int) -> str:
    year, month = divmod(int(ym[:4]) * 12 + int(ym[5:7]) - 1 + months, 12)
    return f'{year:04d}-{month + 1:02d}'


def this_ym() -> str:
    return today().strftime('%Y-%m')


# ---------- queries ----------

SELECT_E = ('SELECT e.id,e.user_id,e.category_id,e.spent_on,e.title,e.amount,e.method,e.note,e.verified,'
            'e.created_at,e.updated_at,c.name category,c.color FROM expenses e JOIN categories c ON c.id=e.category_id ')
SELECT_I = ('SELECT i.id,i.user_id,i.source_id,i.received_on,i.title,i.amount,i.method,i.created_at,'
            's.name source,s.color FROM incomes i JOIN income_sources s ON s.id=i.source_id ')

USER_FIELDS = 'u.id,u.name,u.email,u.currency,u.monthly_budget'


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def current_user():
    token = session.get('sid')
    if not token:
        return None
    return db.row(f'SELECT {USER_FIELDS} FROM auth_sessions s JOIN users u ON u.id=s.user_id '
                  'WHERE s.token_hash=%s AND s.expires_at>%s', (token_hash(token), now()))


def start_login(uid: int) -> None:
    token = secrets.token_hex(32)
    db.q('DELETE FROM auth_sessions WHERE expires_at<=%s', (now(),))
    if session.get('sid'):
        db.q('DELETE FROM auth_sessions WHERE token_hash=%s', (token_hash(session['sid']),))
    db.q('INSERT INTO auth_sessions (token_hash,user_id,expires_at) VALUES (%s,%s,%s)',
         (token_hash(token), uid, now() + timedelta(days=SESSION_DAYS)))
    session['sid'] = token
    session.permanent = True


class Api:
    """One logged-in request."""

    def __init__(self, user: dict, inp: Input):
        self.user, self.uid, self.inp = user, user['id'], inp

    def log(self, action: str, details: str) -> None:
        db.q('INSERT INTO activity_log (user_id,action,details,created_at) VALUES (%s,%s,%s,%s)',
             (self.uid, action, details[:600], now()))

    def is_closed(self, day: date) -> bool:
        return db.val('SELECT 1 FROM month_audits WHERE user_id=%s AND ym=%s AND closed_at IS NOT NULL',
                      (self.uid, day.strftime('%Y-%m'))) is not None

    def guard_open(self, day: date) -> None:
        if self.is_closed(day):
            raise Fail('This month is closed. Reopen it on the Audit page.')

    def own_category(self, cid: int) -> None:
        if not db.val('SELECT 1 FROM categories WHERE id=%s AND user_id=%s', (cid, self.uid)):
            raise Fail('Choose a category.')

    def own_source(self, sid: int) -> None:
        if not db.val('SELECT 1 FROM income_sources WHERE id=%s AND user_id=%s', (sid, self.uid)):
            raise Fail('Choose where the income came from.')

    def total(self, first: date, last: date) -> float:
        return float(db.val('SELECT COALESCE(SUM(amount),0) FROM expenses WHERE user_id=%s AND spent_on BETWEEN %s AND %s',
                            (self.uid, first, last)))

    def by_category(self, first: date, last: date) -> list:
        return db.rows('SELECT c.id,c.name,c.color,c.monthly_budget,COALESCE(SUM(e.amount),0) total,COUNT(e.id) cnt '
                       'FROM categories c LEFT JOIN expenses e ON e.category_id=c.id AND e.spent_on BETWEEN %s AND %s '
                       'WHERE c.user_id=%s GROUP BY c.id,c.name,c.color,c.monthly_budget ORDER BY total DESC, lower(c.name)',
                       (first, last, self.uid))

    def by_source(self, first: date, last: date) -> list:
        return db.rows('SELECT s.id,s.name,s.color,COALESCE(SUM(i.amount),0) total,COUNT(i.id) cnt '
                       'FROM income_sources s LEFT JOIN incomes i ON i.source_id=s.id AND i.received_on BETWEEN %s AND %s '
                       'WHERE s.user_id=%s GROUP BY s.id,s.name,s.color ORDER BY total DESC, s.id',
                       (first, last, self.uid))

    def by_day(self, first: date, last: date) -> list:
        return db.rows('SELECT spent_on d,SUM(amount) total,COUNT(*) cnt FROM expenses '
                       'WHERE user_id=%s AND spent_on BETWEEN %s AND %s GROUP BY spent_on ORDER BY spent_on',
                       (self.uid, first, last))

    def month_entries(self, ym: str) -> list:
        return db.rows(SELECT_E + 'WHERE e.user_id=%s AND e.spent_on BETWEEN %s AND %s ORDER BY e.spent_on,e.id',
                       (self.uid, *range_of(ym)))

    def month_incomes(self, ym: str) -> list:
        return db.rows(SELECT_I + 'WHERE i.user_id=%s AND i.received_on BETWEEN %s AND %s ORDER BY i.received_on,i.id',
                       (self.uid, *range_of(ym)))

    # ---------- income and balance ----------

    def book(self) -> 'Book':
        meta = db.row('SELECT opening,start_ym FROM balance_settings WHERE user_id=%s', (self.uid,))
        sums = db.rows("SELECT 'spent' kind,to_char(spent_on,'YYYY-MM') ym,SUM(amount) total FROM expenses WHERE user_id=%s GROUP BY 2 "
                       "UNION ALL SELECT 'income',to_char(received_on,'YYYY-MM'),SUM(amount) FROM incomes WHERE user_id=%s GROUP BY 2",
                       (self.uid, self.uid))
        return Book(meta or {'opening': Decimal(0), 'start_ym': None}, sums)


class Book:
    """Monthly totals loaded once, so that a 12-month report needs no extra database trips."""

    def __init__(self, meta: dict, sums: list):
        self.opening, self.start = meta['opening'], meta['start_ym']
        self.sums = {'spent': {}, 'income': {}}
        for r in sums:
            self.sums[r['kind']][r['ym']] = r['total']

    def month(self, kind: str, ym: str) -> Decimal:
        return self.sums[kind].get(ym, Decimal(0))

    def statement(self, ym: str) -> dict:
        """One month as a cash book: carried over + income - spent = balance."""
        income, spent = self.month('income', ym), self.month('spent', ym)
        counted = not self.start or ym >= self.start
        carried = None
        if counted:
            earlier = lambda kind: sum((v for m, v in self.sums[kind].items() if (not self.start or m >= self.start) and m < ym), Decimal(0))
            carried = self.opening + earlier('income') - earlier('spent')
        return {'ym': ym, 'counted': counted, 'carried': None if carried is None else float(carried),
                'income': float(income), 'spent': float(spent), 'saved': float(income - spent),
                'balance': float(carried + income - spent) if counted else None}

    def position(self) -> dict:
        """Money in hand: the statement of the current month."""
        return {**self.statement(this_ym()), 'opening': float(self.opening), 'start_ym': self.start}


# ---------- actions ----------

def balance(api: Api):
    return api.book().position()


def income(api: Api):
    ym = ym_in(request.args.get('ym') or this_ym())
    first, last = range_of(ym)
    return {'money': api.book().statement(ym), 'entries': api.month_incomes(ym),
            'sources': api.by_source(first, last), 'closed': api.is_closed(first)}


def income_save(api: Api):
    inp, uid = api.inp, api.uid
    iid = inp.int('id')
    day = date_in(inp.str('received_on', 10, True))
    source = inp.int('source_id')
    amount, title, method, key = inp.money('amount'), inp.str('title', 190), inp.method(), inp.key()
    api.own_source(source)
    api.guard_open(day)
    if not iid and key:
        iid = db.val('SELECT id FROM incomes WHERE user_id=%s AND client_key=%s', (uid, key)) or 0
    if not iid:
        with db.conn().transaction():
            new = db.val('INSERT INTO incomes (user_id,source_id,received_on,title,amount,method,client_key) '
                         'VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (user_id,client_key) DO NOTHING RETURNING id',
                         (uid, source, day, title, amount, method, key))
            if new:
                api.log('income_add', f'{day} {amount} {title}')
        if new:
            return {'ok': True, 'id': new}
        iid = db.val('SELECT id FROM incomes WHERE user_id=%s AND client_key=%s', (uid, key))
    old = db.row('SELECT * FROM incomes WHERE id=%s AND user_id=%s', (iid, uid))
    if not old:
        raise Fail('Income not found.', 404)
    api.guard_open(old['received_on'])
    with db.conn().transaction():
        db.q('UPDATE incomes SET source_id=%s,received_on=%s,title=%s,amount=%s,method=%s WHERE id=%s AND user_id=%s',
             (source, day, title, amount, method, iid, uid))
        api.log('income_update', f"{old['received_on']} {old['amount']} → {day} {amount} {title}")
    return {'ok': True, 'id': iid}


def income_delete(api: Api):
    e = db.row('SELECT * FROM incomes WHERE id=%s AND user_id=%s', (api.inp.int('id'), api.uid))
    if not e:
        raise Fail('Income not found.', 404)
    api.guard_open(e['received_on'])
    with db.conn().transaction():
        db.q('DELETE FROM incomes WHERE id=%s AND user_id=%s', (e['id'], api.uid))
        api.log('income_delete', f"{e['received_on']} {e['amount']} {e['title']}")
    return {'ok': True}


def source_save(api: Api):
    sid = api.inp.int('id')
    name, color = api.inp.str('name', 80, True), api.inp.color()
    if db.val('SELECT 1 FROM income_sources WHERE user_id=%s AND lower(name)=lower(%s) AND id<>%s', (api.uid, name, sid)):
        raise Fail('That income source already exists.')
    if sid:
        api.own_source(sid)
        db.q('UPDATE income_sources SET name=%s,color=%s WHERE id=%s AND user_id=%s', (name, color, sid, api.uid))
    else:
        db.q('INSERT INTO income_sources (user_id,name,color) VALUES (%s,%s,%s)', (api.uid, name, color))
    api.log('source', name)
    return {'ok': True}


def source_delete(api: Api):
    sid = api.inp.int('id')
    api.own_source(sid)
    if db.val('SELECT 1 FROM incomes WHERE source_id=%s LIMIT 1', (sid,)):
        raise Fail('This source has income recorded, so it cannot be deleted.')
    db.q('DELETE FROM income_sources WHERE id=%s AND user_id=%s', (sid, api.uid))
    api.log('source', f'deleted #{sid}')
    return {'ok': True}


def balance_save(api: Api):
    opening = api.inp.money('opening', True)
    start = api.inp.str('start_ym', 7)
    if start != '' and ym_in(start) > this_ym():
        raise Fail('The start month cannot be in the future.')
    db.q('INSERT INTO balance_settings (user_id,opening,start_ym) VALUES (%s,%s,%s) '
         'ON CONFLICT (user_id) DO UPDATE SET opening=EXCLUDED.opening,start_ym=EXCLUDED.start_ym',
         (api.uid, opening, start or None))
    api.log('balance', f"opening {opening}, from {start or 'all records'}")
    return {'ok': True}


def logout(api: Api):
    db.q('DELETE FROM auth_sessions WHERE token_hash=%s', (token_hash(session['sid']),))
    session.clear()
    return {'ok': True}


def dashboard(api: Api):
    now_day, ym = today(), this_ym()
    first, last = range_of(ym)
    prev_first, prev_last = range_of(shift_month(ym, -1))
    # same number of days of last month, for a fair comparison
    prev_to = prev_first.replace(day=min(now_day.day, prev_last.day))
    book = api.book()
    months = []
    for back in range(5, -1, -1):
        m = shift_month(ym, -back)
        months.append({'ym': m, 'income': float(book.month('income', m)), 'spent': float(book.month('spent', m))})
    return {'money': book.position(), 'months': months, 'sources': api.by_source(first, last),
            'today': api.total(now_day, now_day), 'month': float(book.month('spent', ym)),
            'prev_to_date': api.total(prev_first, prev_to),
            'year': api.total(date(now_day.year, 1, 1), date(now_day.year, 12, 31)),
            'days': api.by_day(first, last), 'categories': api.by_category(first, last),
            'recent': db.rows(SELECT_E + 'WHERE e.user_id=%s ORDER BY e.spent_on DESC,e.id DESC LIMIT 7', (api.uid,))}


def entries(api: Api):
    where, params = 'WHERE e.user_id=%s', [api.uid]
    args = request.args
    if args.get('from'):
        where, params = where + ' AND e.spent_on>=%s', params + [date_in(args['from'])]
    if args.get('to'):
        where, params = where + ' AND e.spent_on<=%s', params + [date_in(args['to'])]
    if integer(args.get('category')):
        where, params = where + ' AND e.category_id=%s', params + [integer(args.get('category'))]
    search = text(args.get('q')).strip()
    if search:
        like = '%' + re.sub(r'([%_\\])', r'\\\1', search) + '%'
        where, params = where + ' AND (e.title ILIKE %s OR e.note ILIKE %s)', params + [like, like]
    found = db.row(f'SELECT COUNT(*) cnt,COALESCE(SUM(amount),0) total FROM expenses e {where}', params)
    per, page = 30, max(1, integer(args.get('page')))
    listed = db.rows(SELECT_E + f'{where} ORDER BY e.spent_on DESC,e.id DESC LIMIT {per} OFFSET {(page - 1) * per}', params)
    return {'rows': listed, 'count': found['cnt'], 'total': float(found['total']), 'page': page,
            'pages': max(1, -(-found['cnt'] // per))}


def titles(api: Api):
    """Latest use of each work name, for suggestions and auto-fill."""
    return db.rows('SELECT e.title,e.amount,e.category_id,e.method,x.uses FROM expenses e '
                   'JOIN (SELECT MAX(id) id, COUNT(*) uses FROM expenses WHERE user_id=%s GROUP BY lower(title)) x ON x.id=e.id '
                   'ORDER BY e.id DESC LIMIT 200', (api.uid,))


def entry_save(api: Api):
    inp, uid = api.inp, api.uid
    eid = inp.int('id')
    day = date_in(inp.str('spent_on', 10, True))
    cat = inp.int('category_id')
    title, amount, note = inp.str('title', 190, True), inp.money('amount'), inp.str('note', 500)
    method, key = inp.method(), inp.key()
    api.own_category(cat)
    api.guard_open(day)
    # auto save may repeat a request after a lost reply: the same key must not create a second entry
    if not eid and key:
        eid = db.val('SELECT id FROM expenses WHERE user_id=%s AND client_key=%s', (uid, key)) or 0
    if not eid:
        with db.conn().transaction():
            new = db.val('INSERT INTO expenses (user_id,category_id,spent_on,title,amount,method,note,client_key) '
                         'VALUES (%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (user_id,client_key) DO NOTHING RETURNING id',
                         (uid, cat, day, title, amount, method, note, key))
            if new:
                api.log('create', f'{day} {title} {amount}')
        if new:
            return {'ok': True, 'id': new}
        eid = db.val('SELECT id FROM expenses WHERE user_id=%s AND client_key=%s', (uid, key))
    old = db.row('SELECT * FROM expenses WHERE id=%s AND user_id=%s', (eid, uid))
    if not old:
        raise Fail('Entry not found.', 404)
    api.guard_open(old['spent_on'])
    # nothing changed: keep the audit tick and do not log
    if (old['category_id'], old['spent_on'], old['title'], old['amount'], old['method'], old['note']) == (cat, day, title, amount, method, note):
        return {'ok': True, 'id': eid}
    # an edited entry must be checked again
    with db.conn().transaction():
        db.q('UPDATE expenses SET category_id=%s,spent_on=%s,title=%s,amount=%s,method=%s,note=%s,verified=0,updated_at=%s '
             'WHERE id=%s AND user_id=%s', (cat, day, title, amount, method, note, now(), eid, uid))
        api.log('update', f"{old['spent_on']} {old['title']} {old['amount']} → {day} {title} {amount}")
    return {'ok': True, 'id': eid}


def day_page(api: Api):
    day = date_in(request.args.get('date') or today().isoformat())
    return {'rows': db.rows(SELECT_E + 'WHERE e.user_id=%s AND e.spent_on=%s ORDER BY e.id', (api.uid, day)),
            'closed': api.is_closed(day), 'money': api.book().position()}


def entry_delete(api: Api):
    e = db.row('SELECT * FROM expenses WHERE id=%s AND user_id=%s', (api.inp.int('id'), api.uid))
    if not e:
        raise Fail('Entry not found.', 404)
    api.guard_open(e['spent_on'])
    with db.conn().transaction():
        db.q('DELETE FROM expenses WHERE id=%s AND user_id=%s', (e['id'], api.uid))
        api.log('delete', f"{e['spent_on']} {e['title']} {e['amount']}")
    return {'ok': True}


def categories(api: Api):
    return db.rows('SELECT id,name,color,monthly_budget FROM categories WHERE user_id=%s ORDER BY lower(name)', (api.uid,))


def category_save(api: Api):
    cid = api.inp.int('id')
    name, budget, color = api.inp.str('name', 80, True), api.inp.money('monthly_budget', True), api.inp.color()
    if db.val('SELECT 1 FROM categories WHERE user_id=%s AND lower(name)=lower(%s) AND id<>%s', (api.uid, name, cid)):
        raise Fail('That category already exists.')
    if cid:
        api.own_category(cid)
        db.q('UPDATE categories SET name=%s,color=%s,monthly_budget=%s WHERE id=%s AND user_id=%s', (name, color, budget, cid, api.uid))
    else:
        db.q('INSERT INTO categories (user_id,name,color,monthly_budget) VALUES (%s,%s,%s,%s)', (api.uid, name, color, budget))
    api.log('category', f'{name} ({budget})')
    return {'ok': True}


def category_delete(api: Api):
    cid = api.inp.int('id')
    api.own_category(cid)
    if (db.val('SELECT 1 FROM expenses WHERE category_id=%s LIMIT 1', (cid,))
            or db.val('SELECT 1 FROM recurring WHERE category_id=%s LIMIT 1', (cid,))):
        raise Fail('This category is in use and cannot be deleted.')
    db.q('DELETE FROM categories WHERE id=%s AND user_id=%s', (cid, api.uid))
    api.log('category', f'deleted #{cid}')
    return {'ok': True}


def recurring(api: Api):
    return db.rows('SELECT r.*,c.name category FROM recurring r JOIN categories c ON c.id=r.category_id '
                   'WHERE r.user_id=%s ORDER BY r.day_of_month, r.id', (api.uid,))


def recurring_save(api: Api):
    cat = api.inp.int('category_id')
    api.own_category(cat)
    day = api.inp.int('day_of_month') if api.inp.get('day_of_month') is not None else 1
    db.q('INSERT INTO recurring (user_id,category_id,title,amount,day_of_month) VALUES (%s,%s,%s,%s,%s)',
         (api.uid, cat, api.inp.str('title', 190, True), api.inp.money('amount'), max(1, min(31, day))))
    return {'ok': True}


def recurring_delete(api: Api):
    db.q('DELETE FROM recurring WHERE id=%s AND user_id=%s', (api.inp.int('id'), api.uid))
    return {'ok': True}


def recurring_apply(api: Api):
    ym = ym_in(api.inp.str('ym', 7, True))
    first, last = range_of(ym)
    api.guard_open(first)
    added = 0
    with db.conn().transaction():
        db.q('SELECT pg_advisory_xact_lock(%s)', (api.uid,))  # a double click must not add everything twice
        for r in db.rows('SELECT * FROM recurring WHERE user_id=%s ORDER BY id', (api.uid,)):
            if db.val('SELECT 1 FROM expenses WHERE user_id=%s AND lower(title)=lower(%s) AND category_id=%s AND spent_on BETWEEN %s AND %s',
                      (api.uid, r['title'], r['category_id'], first, last)):
                continue
            day = first.replace(day=min(r['day_of_month'], last.day))
            db.q('INSERT INTO expenses (user_id,category_id,spent_on,title,amount,method) VALUES (%s,%s,%s,%s,%s,%s)',
                 (api.uid, r['category_id'], day, r['title'], r['amount'], r['method']))
            added += 1
        if added:
            api.log('recurring', f'{ym}: {added} entries added')
    return {'added': added}


def month_report(api: Api):
    ym = ym_in(request.args.get('ym') or this_ym())
    first, last = range_of(ym)
    book = api.book()
    return {'ym': ym, 'total': float(book.month('spent', ym)), 'prev': float(book.month('spent', shift_month(ym, -1))),
            'days': api.by_day(first, last), 'categories': api.by_category(first, last), 'entries': api.month_entries(ym),
            'money': book.statement(ym), 'sources': api.by_source(first, last), 'incomes': api.month_incomes(ym)}


def year_report(api: Api):
    year = integer(request.args.get('year', today().year))
    if year < 1900 or year > 2099:
        raise Fail('Invalid year.')
    first, last = date(year, 1, 1), date(year, 12, 31)
    book = api.book()
    return {'months': [book.statement(f'{year:04d}-{m:02d}') for m in range(1, 13)], 'year': year,
            'prev': api.total(date(year - 1, 1, 1), date(year - 1, 12, 31)),
            'cells': db.rows('SELECT category_id,EXTRACT(MONTH FROM spent_on)::int m,SUM(amount) total FROM expenses '
                             'WHERE user_id=%s AND spent_on BETWEEN %s AND %s GROUP BY category_id,2', (api.uid, first, last)),
            'categories': api.by_category(first, last)}


def audit(api: Api):
    ym = ym_in(request.args.get('ym') or this_ym())
    first, last = range_of(ym)
    listed = api.month_entries(ym)
    book = api.book()
    seen = {}
    for e in listed:
        seen.setdefault((e['spent_on'], e['title'].lower(), e['amount']), []).append(e['id'])
    duplicates = [i for ids in seen.values() if len(ids) > 1 for i in ids]
    amounts = sorted(e['amount'] for e in listed)
    large = [e['id'] for e in listed if e['amount'] > amounts[len(amounts) // 2] * 5] if len(amounts) >= 5 else []
    meta = db.row('SELECT note,closed_at FROM month_audits WHERE user_id=%s AND ym=%s', (api.uid, ym))
    return {'money': book.statement(ym), 'ym': ym, 'total': float(book.month('spent', ym)),
            'prev': float(book.month('spent', shift_month(ym, -1))), 'entries': listed,
            'categories': api.by_category(first, last), 'duplicates': duplicates, 'large': large,
            'note': meta['note'] if meta else '', 'closed_at': meta['closed_at'] if meta else None}


def audit_verify(api: Api):
    ym = ym_in(api.inp.str('ym', 7, True))
    first, last = range_of(ym)
    api.guard_open(first)
    value = 1 if truthy(api.inp.get('verified')) else 0
    if truthy(api.inp.get('all')):
        db.q('UPDATE expenses SET verified=%s WHERE user_id=%s AND spent_on BETWEEN %s AND %s', (value, api.uid, first, last))
    else:
        db.q('UPDATE expenses SET verified=%s WHERE id=%s AND user_id=%s AND spent_on BETWEEN %s AND %s',
             (value, api.inp.int('id'), api.uid, first, last))
    return {'ok': True}


def audit_save(api: Api):
    ym = ym_in(api.inp.str('ym', 7, True))
    note, state = api.inp.str('note', 2000), api.inp.get('state')
    db.q('INSERT INTO month_audits (user_id,ym) VALUES (%s,%s) ON CONFLICT DO NOTHING', (api.uid, ym))
    db.q('UPDATE month_audits SET note=%s WHERE user_id=%s AND ym=%s', (note, api.uid, ym))
    if state == 'close':
        if db.val('SELECT COUNT(*) FROM expenses WHERE user_id=%s AND verified=0 AND spent_on BETWEEN %s AND %s',
                  (api.uid, *range_of(ym))):
            raise Fail('Verify every entry before closing.')
        db.q('UPDATE month_audits SET closed_at=%s WHERE user_id=%s AND ym=%s', (now(), api.uid, ym))
        api.log('audit_close', ym)
    elif state == 'reopen':
        db.q('UPDATE month_audits SET closed_at=NULL WHERE user_id=%s AND ym=%s', (api.uid, ym))
        api.log('audit_reopen', ym)
    return {'ok': True}


def activity(api: Api):
    return db.rows('SELECT action,details,created_at FROM activity_log WHERE user_id=%s ORDER BY id DESC LIMIT 100', (api.uid,))


def settings_save(api: Api):
    db.q('UPDATE users SET name=%s,currency=%s,monthly_budget=%s WHERE id=%s',
         (api.inp.str('name', 100, True), api.inp.str('currency', 8, True), api.inp.money('monthly_budget', True), api.uid))
    return {'user': current_user()}


def password(api: Api):
    current, new = text(api.inp.get('current')), text(api.inp.get('new'))
    if not password_matches(db.val('SELECT password_hash FROM users WHERE id=%s', (api.uid,)), current):
        raise Fail('Current password is wrong.')
    if len(new.encode()) < 8:
        raise Fail('New password needs at least 8 characters.')
    if len(new) > 1000:
        raise Fail('New password is too long.')
    db.q('UPDATE users SET password_hash=%s WHERE id=%s', (hash_password(new), api.uid))
    db.q('DELETE FROM auth_sessions WHERE user_id=%s', (api.uid,))  # other devices must log in again
    session.pop('sid', None)
    start_login(api.uid)
    api.log('password', 'changed')
    return {'ok': True}


def export_csv(api: Api):
    def safe(value):
        # stop spreadsheet apps from running text as a formula
        value = str(value)
        return "'" + value if value[:1] in ('=', '+', '-', '@', '\t', '\r') else value

    out = io.StringIO()
    out.write('\ufeff')
    writer = csv.writer(out)
    writer.writerow(['Date', 'Type', 'Name', 'Category / Source', 'Amount', 'Method', 'Note', 'Verified'])
    for e in db.rows(SELECT_I + 'WHERE i.user_id=%s ORDER BY i.received_on,i.id', (api.uid,)):
        writer.writerow([e['received_on'], 'Income', safe(e['title']), safe(e['source']), e['amount'], e['method'], '', ''])
    for e in db.rows(SELECT_E + 'WHERE e.user_id=%s ORDER BY e.spent_on,e.id', (api.uid,)):
        writer.writerow([e['spent_on'], 'Expense', safe(e['title']), safe(e['category']), e['amount'], e['method'],
                         safe(e['note']), 'yes' if e['verified'] else 'no'])
    return Response(out.getvalue(), content_type='text/csv; charset=utf-8',
                    headers={'Content-Disposition': f'attachment; filename="hisab-khata-{today()}.csv"'})


# name -> (function, must be sent with POST)
ACTIONS = {
    'balance': (balance, False), 'income': (income, False), 'dashboard': (dashboard, False),
    'entries': (entries, False), 'titles': (titles, False), 'day': (day_page, False),
    'categories': (categories, False), 'recurring': (recurring, False), 'month_report': (month_report, False),
    'year_report': (year_report, False), 'audit': (audit, False), 'activity': (activity, False),
    'export_csv': (export_csv, False),
    'income_save': (income_save, True), 'income_delete': (income_delete, True), 'source_save': (source_save, True),
    'source_delete': (source_delete, True), 'balance_save': (balance_save, True), 'logout': (logout, True),
    'entry_save': (entry_save, True), 'entry_delete': (entry_delete, True), 'category_save': (category_save, True),
    'category_delete': (category_delete, True), 'recurring_save': (recurring_save, True),
    'recurring_delete': (recurring_delete, True), 'recurring_apply': (recurring_apply, True),
    'audit_verify': (audit_verify, True), 'audit_save': (audit_save, True), 'settings_save': (settings_save, True),
    'password': (password, True),
}


def me():
    return current_user()


def login(inp: Input):
    ip = client_ip(request)
    db.q('DELETE FROM login_attempts WHERE attempted_at<%s', (now() - timedelta(seconds=900),))
    if db.val('SELECT COUNT(*) FROM login_attempts WHERE ip=%s', (ip,)) >= 8:
        raise Fail('Too many attempts. Try again in 15 minutes.', 429)
    email = inp.str('email', 190, True).lower()
    found = db.row('SELECT id,password_hash FROM users WHERE email=%s', (email,))
    if not found or not password_matches(found['password_hash'], text(inp.get('password'))):
        db.q('INSERT INTO login_attempts (ip,attempted_at) VALUES (%s,%s)', (ip, now()))
        logging.getLogger('khata').info('failed login')
        raise Fail('Wrong email or password.', 401)
    start_login(found['id'])
    db.q('DELETE FROM login_attempts WHERE ip=%s', (ip,))
    return current_user()
