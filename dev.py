"""Run on your own computer (not used on Vercel):  python dev.py   then open http://127.0.0.1:5000
Put DATABASE_URL, SECRET_KEY and SETUP_KEY in a file named .env first (see env.example)."""
import os
from pathlib import Path

root = Path(__file__).parent
if (root / '.env').exists():
    for line in (root / '.env').read_text(encoding='utf-8').splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            os.environ.setdefault(key.strip(), value.strip())

from flask import send_from_directory  # noqa: E402
from app import app  # noqa: E402


@app.get('/assets/<path:name>')
def assets(name):
    return send_from_directory(root / 'public' / 'assets', name)


if __name__ == '__main__':
    app.run(host='127.0.0.1', port=int(os.environ.get('PORT', 5000)), threaded=True)
