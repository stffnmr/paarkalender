"""Paarkalender: gemeinsame Ansicht der Termine zweier Personen.

Jede Person hängt eigene Kalender-Links (ICS) an, dazu gibt es allgemeine Quellen (Müll, Ferien, …).
Regeln je Quelle entscheiden beim Abruf, was mit Titel, nur als „belegt“ oder gar nicht übernommen wird –
Ausgeblendetes wird nie gespeichert. Gemeinsame Termine entstehen direkt in der App.
"""

import hashlib
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from flask import Flask, abort, g, jsonify, redirect, render_template, request, session, url_for
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

import quellen

DATA_DIR = os.environ.get("PAAR_DATA", "/data")
DB_PATH = os.path.join(DATA_DIR, "paarkalender.db")
TZ = ZoneInfo(os.environ.get("TZ", "Europe/Berlin"))
MAX_FAILS = 5
LOCK_SECONDS = 300
SCHEMA_VERSION = "1"
COLORS = ["#A3245A", "#1F4E99", "#0B6E7F", "#5B3FA0", "#B42318", "#7A5300", "#4A5560", "#0E5A4A"]
SYMBOLS = ["", "muell", "geb", "tag", "ferien"]
EVERY = [15, 30, 60, 180, 1440]

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    side INTEGER NOT NULL DEFAULT 0,          -- 0 = linke Spalte, 1 = rechte Spalte
    is_admin INTEGER NOT NULL DEFAULT 0,
    pw_hash TEXT NOT NULL,
    epoch TEXT NOT NULL                       -- neu gewürfelt = alle Geräte abgemeldet
);
CREATE TABLE IF NOT EXISTS sources (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,   -- NULL = allgemeine Quelle
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    every_min INTEGER NOT NULL DEFAULT 30,
    rules TEXT NOT NULL DEFAULT '{}',
    symbol TEXT NOT NULL DEFAULT '',
    in_list INTEGER NOT NULL DEFAULT 0,
    fetched_at TEXT, ok_at TEXT, error TEXT, n_read INTEGER, n_kept INTEGER
);
-- Termine: aus einer Quelle (source_id) oder gemeinsam, in der App angelegt (source_id NULL).
-- Ganztägig: start/end als Datum, end exklusiv. Sonst Ortszeit 'YYYY-MM-DDTHH:MM'.
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY,
    source_id INTEGER REFERENCES sources(id) ON DELETE CASCADE,
    start TEXT NOT NULL,
    end TEXT NOT NULL,
    allday INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL,
    busy INTEGER NOT NULL DEFAULT 0,
    location TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT
);
CREATE INDEX IF NOT EXISTS events_start ON events(start);
CREATE INDEX IF NOT EXISTS events_source ON events(source_id);
"""


def now_local():
    return datetime.now(TZ)


def connect():
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    return con


def init_db():
    os.makedirs(DATA_DIR, exist_ok=True)
    con = connect()
    con.execute("PRAGMA journal_mode = WAL")
    con.executescript(SCHEMA)
    con.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema', ?)", (SCHEMA_VERSION,))
    con.commit()
    con.close()


def load_secret_key():
    env = os.environ.get("PAAR_SECRET_KEY")
    if env:
        return env
    path = os.path.join(DATA_DIR, "secret_key")
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        with open(path) as f:
            return f.read().strip()
    key = secrets.token_hex(32)
    with os.fdopen(fd, "w") as f:
        f.write(key)
    return key


init_db()

app = Flask(__name__)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=int(os.environ.get("PAAR_PROXY_HOPS", "1")), x_proto=1, x_host=1)
app.config.update(
    SECRET_KEY=load_secret_key(),
    SESSION_COOKIE_NAME="paar_session",
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("PAAR_SECURE_COOKIE", "1") != "0",
    # Als Web-App auf dem Handy: einmal anmelden, dann bleibt das Gerät angemeldet.
    # Jede Nutzung verlängert die Frist; Browser kappen Cookies ohnehin bei 400 Tagen.
    PERMANENT_SESSION_LIFETIME=timedelta(days=365),
    SESSION_REFRESH_EACH_REQUEST=True,
    MAX_CONTENT_LENGTH=1024 * 1024,
)


# Statische Dateien mit Fingerabdruck (?v=…): nach einem Deploy lädt jedes Gerät neu, auch die Web-App
_static_versions = {}


@app.url_defaults
def static_version(endpoint, values):
    if endpoint != "static" or "filename" not in values or "v" in values:
        return
    path = os.path.join(app.static_folder, values["filename"])
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return
    cached = _static_versions.get(path)
    if not cached or cached[0] != mtime:
        with open(path, "rb") as f:
            cached = (mtime, hashlib.sha256(f.read()).hexdigest()[:10])
        _static_versions[path] = cached
    values["v"] = cached[1]


def db():
    if "db" not in g:
        g.db = connect()
    return g.db


@app.teardown_appcontext
def close_db(_exc):
    con = g.pop("db", None)
    if con is not None:
        con.close()


# --- Anmeldung ---------------------------------------------------------------

_fails = {}
_fails_lock = threading.Lock()


def is_locked(ip):
    with _fails_lock:
        entry = _fails.get(ip)
        return bool(entry and entry[1] > time.time())


def register_fail(ip):
    with _fails_lock:
        count, _until = _fails.get(ip, (0, 0))
        count += 1
        _fails[ip] = (0, time.time() + LOCK_SECONDS) if count >= MAX_FAILS else (count, 0)


def current_user():
    if "user" not in g:
        g.user = None
        uid = session.get("uid")
        if uid:
            row = db().execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
            if row and secrets.compare_digest(row["epoch"], session.get("epoch", "")):
                g.user = row
    return g.user


def csrf_token():
    if "csrf" not in session:
        session["csrf"] = secrets.token_urlsafe(24)
    return session["csrf"]


def check_csrf():
    sent = request.form.get("csrf", "")
    if not sent or not secrets.compare_digest(sent, session.get("csrf", "")):
        abort(400)


@app.before_request
def guard_api():
    if not request.path.startswith("/api/"):
        return None
    if current_user() is None:
        return jsonify(error="nicht angemeldet"), 401
    if request.method != "GET" and request.headers.get("X-Paar") != "1":
        abort(403)
    return None


@app.after_request
def security_headers(resp):
    resp.headers.setdefault("Content-Security-Policy", (
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    ))
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Referrer-Policy"] = "no-referrer"
    if request.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


@app.route("/login", methods=["GET", "POST"])
def login():
    error = None
    no_users = db().execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
    if request.method == "POST":
        check_csrf()
        ip = request.remote_addr or "?"
        if is_locked(ip):
            error = "Zu viele Fehlversuche. Bitte in ein paar Minuten noch einmal."
        else:
            row = db().execute("SELECT * FROM users WHERE username = ?",
                               (request.form.get("username", "").strip(),)).fetchone()
            # Auch ohne passenden Namen einen Hash prüfen, damit die Antwortzeit nichts verrät
            pw_ok = check_password_hash(row["pw_hash"] if row else DUMMY_HASH, request.form.get("password", ""))
            if row and pw_ok:
                session.clear()
                session["uid"] = row["id"]
                session["epoch"] = row["epoch"]
                session.permanent = True
                return redirect(url_for("index"))
            register_fail(ip)
            time.sleep(0.5)
            error = "Benutzername oder Passwort stimmt nicht."
    return render_template("login.html", error=error, csrf=csrf_token(), no_users=no_users)


DUMMY_HASH = generate_password_hash(secrets.token_hex(16))


@app.post("/logout")
def logout():
    check_csrf()
    session.clear()
    return redirect(url_for("login"))


@app.get("/")
def index():
    if current_user() is None:
        return redirect(url_for("login"))
    return render_template("index.html", csrf=csrf_token())


@app.get("/sw.js")
def service_worker():
    resp = app.send_static_file("sw.js")
    resp.headers["Cache-Control"] = "no-cache"
    resp.headers["Service-Worker-Allowed"] = "/"
    return resp


@app.get("/healthz")
def healthz():
    return "ok"


# --- Eingaben prüfen -----------------------------------------------------------

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_RE = re.compile(r"^\d{2}:\d{2}$")
COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


def payload():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        abort(400)
    return data


def bad(msg):
    return jsonify(error=msg), 400


def jsonify_abort(msg):
    resp = jsonify(error=msg)
    resp.status_code = 400
    return resp


FIELD_NAMES = {"title": "Titel", "name": "Name", "url": "Link", "username": "Benutzername"}


def text(data, key, maxlen, required=False):
    val = data.get(key, "")
    if not isinstance(val, str):
        abort(400)
    val = val.strip()[:maxlen]
    if required and not val:
        abort(jsonify_abort(f"{FIELD_NAMES.get(key, key)} fehlt"))
    return val


def valid_date(s):
    if not isinstance(s, str) or not DATE_RE.match(s):
        return None
    try:
        return date.fromisoformat(s)
    except ValueError:
        return None


def valid_time(s):
    if not isinstance(s, str) or not TIME_RE.match(s):
        return None
    h, m = int(s[:2]), int(s[3:])
    return s if h < 24 and m < 60 else None


def require_admin():
    if not current_user()["is_admin"]:
        abort(403)


# --- Grunddaten ------------------------------------------------------------------

def user_public(row):
    return {"id": row["id"], "name": row["name"], "color": row["color"], "side": row["side"]}


@app.get("/api/me")
def api_me():
    me = current_user()
    users = db().execute("SELECT * FROM users ORDER BY side, id").fetchall()
    return jsonify(
        me={**user_public(me), "username": me["username"], "is_admin": bool(me["is_admin"])},
        users=[user_public(u) for u in users],
        today=now_local().date().isoformat(),
        colors=COLORS,
    )


# --- Termine ---------------------------------------------------------------------

def event_json(row, owner_of):
    sid = row["source_id"]
    if sid is None:
        who, symbol, in_list, source = "j", "", 1, "Gemeinsam"
    else:
        src = owner_of[sid]
        who = src["owner_id"] if src["owner_id"] is not None else "a"
        symbol, in_list, source = src["symbol"], src["in_list"], src["name"]
    return {
        "id": row["id"], "who": who, "start": row["start"], "end": row["end"], "allday": bool(row["allday"]),
        "title": row["title"], "busy": bool(row["busy"]), "location": row["location"], "note": row["note"],
        "symbol": symbol, "in_list": bool(in_list), "source": source, "editable": sid is None,
    }


@app.get("/api/events")
def api_events():
    start = valid_date(request.args.get("from", ""))
    end = valid_date(request.args.get("to", ""))
    if not start or not end or end <= start or (end - start).days > 120:
        return bad("Zeitraum ungültig")
    con = db()
    sources = {r["id"]: r for r in con.execute("SELECT id, owner_id, name, symbol, in_list FROM sources")}
    rows = con.execute(
        "SELECT * FROM events WHERE start < ? AND end > ? ORDER BY allday DESC, start, id",
        (end.isoformat(), start.isoformat()),
    ).fetchall()
    return jsonify(events=[event_json(r, sources) for r in rows])


def joint_from(data):
    title = text(data, "title", 200, required=True)
    d1 = valid_date(data.get("date"))
    d2 = valid_date(data.get("date_end") or data.get("date"))
    if not d1 or not d2 or d2 < d1:
        abort(jsonify_abort("Datum ungültig"))
    if data.get("allday"):
        start, end, allday = d1.isoformat(), (d2 + timedelta(days=1)).isoformat(), 1
    else:
        t1 = valid_time(data.get("from"))
        t2 = valid_time(data.get("to")) or t1
        if not t1:
            abort(jsonify_abort("Uhrzeit fehlt"))
        start, end, allday = f"{d1.isoformat()}T{t1}", f"{d2.isoformat()}T{t2}", 0
        if end < start:
            abort(jsonify_abort("Ende liegt vor dem Beginn"))
    return dict(title=title, start=start, end=end, allday=allday,
                location=text(data, "location", 200), note=text(data, "note", 2000))


@app.post("/api/joint")
def api_joint_create():
    ev = joint_from(payload())
    con = db()
    cur = con.execute(
        "INSERT INTO events (source_id, start, end, allday, title, location, note, created_by, updated_at) "
        "VALUES (NULL, :start, :end, :allday, :title, :location, :note, :uid, :now)",
        {**ev, "uid": current_user()["id"], "now": now_local().isoformat(timespec="seconds")},
    )
    con.commit()
    return jsonify(id=cur.lastrowid), 201


@app.put("/api/joint/<int:eid>")
def api_joint_update(eid):
    ev = joint_from(payload())
    con = db()
    cur = con.execute(
        "UPDATE events SET start=:start, end=:end, allday=:allday, title=:title, location=:location, note=:note, "
        "updated_at=:now WHERE id=:id AND source_id IS NULL",
        {**ev, "id": eid, "now": now_local().isoformat(timespec="seconds")},
    )
    con.commit()
    if not cur.rowcount:
        abort(404)
    return jsonify(ok=True)


@app.delete("/api/joint/<int:eid>")
def api_joint_delete(eid):
    con = db()
    cur = con.execute("DELETE FROM events WHERE id = ? AND source_id IS NULL", (eid,))
    con.commit()
    if not cur.rowcount:
        abort(404)
    return jsonify(ok=True)


# --- Quellen -----------------------------------------------------------------------

def source_json(row, full):
    out = {
        "id": row["id"], "owner_id": row["owner_id"], "name": row["name"], "every_min": row["every_min"],
        "symbol": row["symbol"], "in_list": bool(row["in_list"]),
        "fetched_at": row["fetched_at"], "ok_at": row["ok_at"], "error": row["error"],
        "n_read": row["n_read"], "n_kept": row["n_kept"],
    }
    if full:  # Link und Regeln nur für die eigene bzw. eine allgemeine Quelle
        out["url"] = row["url"]
        out["rules"] = json.loads(row["rules"] or "{}")
    return out


def may_edit(row):
    return row["owner_id"] is None or row["owner_id"] == current_user()["id"]


@app.get("/api/sources")
def api_sources():
    rows = db().execute("SELECT * FROM sources ORDER BY owner_id IS NULL, owner_id, name COLLATE NOCASE").fetchall()
    return jsonify(sources=[source_json(r, may_edit(r)) for r in rows])


def source_from(data):
    general = bool(data.get("general"))
    name = text(data, "name", 120, required=True)
    url = text(data, "url", 2000, required=True)
    try:
        url = quellen.check_url(url)
    except quellen.SourceError as e:
        abort(jsonify_abort(str(e)))
    every = data.get("every_min", 30)
    if every not in EVERY:
        every = 30
    symbol = data.get("symbol", "") if general else ""
    if symbol not in SYMBOLS:
        symbol = ""
    try:
        rules = quellen.clean_rules(data.get("rules") or {})
    except quellen.SourceError as e:
        abort(jsonify_abort(str(e)))
    return dict(general=general, name=name, url=url, every_min=every, symbol=symbol,
                in_list=1 if (general and data.get("in_list")) else 0, rules=json.dumps(rules, ensure_ascii=False))


@app.post("/api/sources")
def api_source_create():
    src = source_from(payload())
    con = db()
    cur = con.execute(
        "INSERT INTO sources (owner_id, name, url, every_min, rules, symbol, in_list) "
        "VALUES (:owner, :name, :url, :every_min, :rules, :symbol, :in_list)",
        {**src, "owner": None if src["general"] else current_user()["id"]},
    )
    con.commit()
    sid = cur.lastrowid
    quellen.refresh(connect, sid, TZ)
    row = con.execute("SELECT * FROM sources WHERE id = ?", (sid,)).fetchone()
    return jsonify(source=source_json(row, True)), 201


def own_source(sid):
    row = db().execute("SELECT * FROM sources WHERE id = ?", (sid,)).fetchone()
    if row is None:
        abort(404)
    if not may_edit(row):
        abort(403)
    return row


@app.put("/api/sources/<int:sid>")
def api_source_update(sid):
    old = own_source(sid)
    src = source_from({**payload(), "general": old["owner_id"] is None})
    con = db()
    con.execute(
        "UPDATE sources SET name=:name, url=:url, every_min=:every_min, rules=:rules, symbol=:symbol, "
        "in_list=:in_list WHERE id=:id", {**src, "id": sid})
    con.commit()
    if src["url"] != old["url"] or src["rules"] != old["rules"]:
        quellen.refresh(connect, sid, TZ)
    row = con.execute("SELECT * FROM sources WHERE id = ?", (sid,)).fetchone()
    return jsonify(source=source_json(row, True))


@app.delete("/api/sources/<int:sid>")
def api_source_delete(sid):
    own_source(sid)
    con = db()
    con.execute("DELETE FROM sources WHERE id = ?", (sid,))
    con.commit()
    return jsonify(ok=True)


@app.post("/api/sources/<int:sid>/refresh")
def api_source_refresh(sid):
    own_source(sid)
    quellen.refresh(connect, sid, TZ)
    row = db().execute("SELECT * FROM sources WHERE id = ?", (sid,)).fetchone()
    return jsonify(source=source_json(row, True))


@app.post("/api/sources/preview")
def api_source_preview():
    """Was würde aus diesem Link mit diesen Regeln in den nächsten 14 Tagen? Speichert nichts."""
    data = payload()
    try:
        url = quellen.check_url(text(data, "url", 2000, required=True))
        rules = quellen.clean_rules(data.get("rules") or {})
        start = now_local().date()
        items = quellen.preview(url, rules, start, start + timedelta(days=14), TZ)
    except quellen.SourceError as e:
        return bad(str(e))
    return jsonify(items=items)


# --- Nutzer -----------------------------------------------------------------------

def check_password_rules(pw):
    if not isinstance(pw, str) or len(pw) < 12:
        abort(jsonify_abort("Das Passwort braucht mindestens 12 Zeichen."))


@app.get("/api/users")
def api_users():
    require_admin()
    rows = db().execute("SELECT * FROM users ORDER BY side, id").fetchall()
    return jsonify(users=[{**user_public(r), "username": r["username"], "is_admin": bool(r["is_admin"])} for r in rows])


@app.post("/api/users")
def api_user_create():
    require_admin()
    data = payload()
    username = text(data, "username", 40, required=True)
    if not re.match(r"^[A-Za-z0-9._-]+$", username):
        return bad("Benutzername: nur Buchstaben, Ziffern, Punkt, Bindestrich")
    check_password_rules(data.get("password"))
    color = data.get("color") if COLOR_RE.match(str(data.get("color", ""))) else COLORS[0]
    con = db()
    try:
        cur = con.execute(
            "INSERT INTO users (username, name, color, side, is_admin, pw_hash, epoch) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (username, text(data, "name", 40, required=True), color, 1 if data.get("side") else 0,
             1 if data.get("is_admin") else 0, generate_password_hash(data["password"]), secrets.token_hex(8)))
    except sqlite3.IntegrityError:
        return bad("Diesen Benutzernamen gibt es schon.")
    con.commit()
    return jsonify(id=cur.lastrowid), 201


@app.put("/api/users/<int:uid>")
def api_user_update(uid):
    """Admins ändern alle, alle anderen nur Name und Farbe von sich selbst."""
    me = current_user()
    if uid != me["id"]:
        require_admin()
    data = payload()
    con = db()
    row = con.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
    if row is None:
        abort(404)
    name = text(data, "name", 40) or row["name"]
    color = data.get("color") if COLOR_RE.match(str(data.get("color", ""))) else row["color"]
    side, is_admin = row["side"], row["is_admin"]
    if me["is_admin"]:
        if "side" in data:
            side = 1 if data["side"] else 0
        if "is_admin" in data and uid != me["id"]:  # sich selbst nicht aussperren
            is_admin = 1 if data["is_admin"] else 0
    con.execute("UPDATE users SET name=?, color=?, side=?, is_admin=? WHERE id=?", (name, color, side, is_admin, uid))
    if data.get("password"):
        if uid == me["id"] and not check_password_hash(row["pw_hash"], str(data.get("current_password", ""))):
            return bad("Das bisherige Passwort stimmt nicht.")
        check_password_rules(data["password"])
        epoch = secrets.token_hex(8)
        con.execute("UPDATE users SET pw_hash=?, epoch=? WHERE id=?", (generate_password_hash(data["password"]), epoch, uid))
        if uid == me["id"]:
            session["epoch"] = epoch  # dieses Gerät bleibt angemeldet, alle anderen nicht
    con.commit()
    return jsonify(ok=True)


@app.delete("/api/users/<int:uid>")
def api_user_delete(uid):
    require_admin()
    if uid == current_user()["id"]:
        return bad("Du kannst dich nicht selbst entfernen.")
    con = db()
    con.execute("DELETE FROM users WHERE id = ?", (uid,))
    con.commit()
    return jsonify(ok=True)


quellen.start_scheduler(connect, DATA_DIR, TZ)
