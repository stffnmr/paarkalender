"""Kalender-Links (ICS) abrufen, Regeln anwenden, Termine speichern.

Regeln je Quelle (JSON):
    {"rules": [{"if": {"category": "Privat"}, "then": "show"},
               {"if": {"category": "Dienstlich", "end_before": "14:00"}, "then": "hide"},
               {"if": {"category": "Dienstlich"}, "then": "busy", "label": "Schule"}],
     "default": "busy", "label": "Belegt"}
Bedingungen einer Regel gelten zusammen (und); leere Bedingungen passen immer. Die erste passende Regel gilt,
sonst "default". "busy" speichert nur den Zeitraum mit dem Ersatztitel, "hide" speichert nichts.
"""

import fcntl
import ipaddress
import json
import os
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta

import icalendar
import recurring_ical_events

MAX_BYTES = 5 * 1024 * 1024
TIMEOUT = 20
PAST_DAYS = 45
FUTURE_DAYS = 200
ACTIONS = ("show", "busy", "hide")
COND_KEYS = ("category", "title", "end_before", "start_from", "allday")


class SourceError(Exception):
    pass


# --- Link prüfen und abrufen ------------------------------------------------------------

def _public_host(host):
    """Nur Adressen im öffentlichen Internet – keine Container, kein Tunnel, kein localhost."""
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        raise SourceError("Adresse nicht gefunden")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not ip.is_global:
            raise SourceError("Nur öffentliche Adressen sind erlaubt")


def check_url(url):
    url = url.strip()
    if url.lower().startswith("webcal://"):
        url = "https://" + url[9:]
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise SourceError("Bitte einen Link mit https:// (oder webcal://) angeben")
    return url


class _CheckedRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        parts = urllib.parse.urlsplit(newurl)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise SourceError("Weiterleitung auf eine ungültige Adresse")
        _public_host(parts.hostname)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_opener = urllib.request.build_opener(_CheckedRedirect)


def fetch(url):
    _public_host(urllib.parse.urlsplit(url).hostname)
    req = urllib.request.Request(url, headers={"User-Agent": "Paarkalender/1.0", "Accept": "text/calendar, */*"})
    try:
        with _opener.open(req, timeout=TIMEOUT) as resp:
            data = resp.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as e:
        raise SourceError(f"Server antwortet mit Fehler {e.code}")
    except (urllib.error.URLError, OSError) as e:
        raise SourceError(f"Nicht erreichbar ({getattr(e, 'reason', e)})")
    if len(data) > MAX_BYTES:
        raise SourceError("Kalender ist größer als 5 MB")
    return data


# --- Lesen ---------------------------------------------------------------------------

def _local(value, tz):
    """date bleibt date; datetime → naive Ortszeit."""
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            value = value.astimezone(tz)
        return value.replace(tzinfo=None, second=0, microsecond=0)
    return value


def _categories(comp):
    raw = comp.get("CATEGORIES")
    if raw is None:
        return []
    out = []
    for item in raw if isinstance(raw, list) else [raw]:
        for c in getattr(item, "cats", [item]):
            out.append(str(c).strip())
    return [c for c in out if c]


def parse(data, start, end, tz):
    """Alle Vorkommen zwischen start und end (date), Wiederholungen aufgelöst."""
    try:
        cal = icalendar.Calendar.from_ical(data)
        occurrences = recurring_ical_events.of(cal).between(start, end)
    except Exception as e:  # kaputte oder fremde Formate
        raise SourceError(f"Kein lesbarer Kalender ({type(e).__name__})")
    out = []
    for comp in occurrences:
        if comp.name != "VEVENT" or str(comp.get("STATUS", "")).upper() == "CANCELLED":
            continue
        s = _local(comp.decoded("DTSTART"), tz)
        if "DTEND" in comp:
            e = _local(comp.decoded("DTEND"), tz)
        elif "DURATION" in comp:
            e = s + comp.decoded("DURATION")
        else:
            e = s + timedelta(days=1) if not isinstance(s, datetime) else s
        allday = not isinstance(s, datetime)
        if allday:
            if isinstance(e, datetime):
                e = e.date()
            if e <= s:
                e = s + timedelta(days=1)
            start_s, end_s = s.isoformat(), e.isoformat()
        else:
            if not isinstance(e, datetime):
                e = datetime.combine(e, datetime.min.time())
            if e < s:
                e = s
            start_s, end_s = s.strftime("%Y-%m-%dT%H:%M"), e.strftime("%Y-%m-%dT%H:%M")
        out.append({
            "start": start_s, "end": end_s, "allday": allday,
            "title": str(comp.get("SUMMARY", "")).strip() or "(ohne Titel)",
            "location": str(comp.get("LOCATION", "")).strip()[:200],
            "categories": _categories(comp),
        })
    out.sort(key=lambda x: (x["start"], x["title"]))
    return out


# --- Regeln --------------------------------------------------------------------------

def _hhmm(s):
    if not isinstance(s, str) or len(s) != 5 or s[2] != ":" or not (s[:2] + s[3:]).isdigit():
        return None
    return s if int(s[:2]) < 24 and int(s[3:]) < 60 else None


def clean_rules(raw):
    if not isinstance(raw, dict):
        raise SourceError("Regeln ungültig")
    rules = []
    for r in raw.get("rules", [])[:20]:
        if not isinstance(r, dict) or r.get("then") not in ACTIONS:
            raise SourceError("Regel ungültig")
        cond_in = r.get("if") or {}
        cond = {}
        for k in ("category", "title"):
            v = cond_in.get(k)
            if isinstance(v, str) and v.strip():
                cond[k] = v.strip()[:80]
        for k in ("end_before", "start_from"):
            if cond_in.get(k):
                if not _hhmm(cond_in[k]):
                    raise SourceError("Uhrzeit in einer Regel ungültig (HH:MM)")
                cond[k] = cond_in[k]
        if isinstance(cond_in.get("allday"), bool):
            cond["allday"] = cond_in["allday"]
        rule = {"if": cond, "then": r["then"]}
        if r["then"] == "busy" and isinstance(r.get("label"), str) and r["label"].strip():
            rule["label"] = r["label"].strip()[:60]
        rules.append(rule)
    default = raw.get("default", "show")
    if default not in ACTIONS:
        default = "show"
    out = {"rules": rules, "default": default}
    if isinstance(raw.get("label"), str) and raw["label"].strip():
        out["label"] = raw["label"].strip()[:60]
    return out


def _matches(cond, ev):
    if "category" in cond and cond["category"].casefold() not in (c.casefold() for c in ev["categories"]):
        return False
    if "title" in cond and cond["title"].casefold() not in ev["title"].casefold():
        return False
    if "allday" in cond and cond["allday"] != ev["allday"]:
        return False
    if "end_before" in cond:
        # nur Termine, die am selben Tag bis zu dieser Uhrzeit enden
        if ev["allday"] or ev["end"][:10] != ev["start"][:10] or ev["end"][11:] > cond["end_before"]:
            return False
    if "start_from" in cond:
        if ev["allday"] or ev["start"][11:] < cond["start_from"]:
            return False
    return True


def decide(ev, rules):
    """→ (Aktion, Ersatztitel für „belegt“)"""
    for r in rules.get("rules", []):
        if _matches(r["if"], ev):
            return r["then"], r.get("label") or rules.get("label") or "Belegt"
    return rules.get("default", "show"), rules.get("label") or "Belegt"


def apply(events, rules):
    kept = []
    for ev in events:
        action, label = decide(ev, rules)
        if action == "hide":
            continue
        if action == "busy":
            kept.append({**ev, "title": label, "location": "", "busy": True})
        else:
            kept.append({**ev, "busy": False})
    return kept


def preview(url, rules, start, end, tz):
    events = parse(fetch(url), start, end, tz)
    items = []
    for ev in events:
        action, label = decide(ev, rules)
        items.append({
            "start": ev["start"], "end": ev["end"], "allday": ev["allday"], "action": action,
            "title": label if action == "busy" else ev["title"], "original": ev["title"],
            "categories": ev["categories"],
        })
    return items


# --- Abruf und Zeitplan ----------------------------------------------------------------

def _now(tz):
    return datetime.now(tz).isoformat(timespec="seconds")


def refresh(connect, sid, tz):
    """Eine Quelle neu abrufen. Bei Fehlern bleiben die bisherigen Termine stehen."""
    con = connect()
    try:
        src = con.execute("SELECT * FROM sources WHERE id = ?", (sid,)).fetchone()
        if src is None:
            return
        today = datetime.now(tz).date()
        try:
            events = parse(fetch(src["url"]), today - timedelta(days=PAST_DAYS), today + timedelta(days=FUTURE_DAYS), tz)
            kept = apply(events, json.loads(src["rules"] or "{}"))
        except SourceError as e:
            con.execute("UPDATE sources SET fetched_at = ?, error = ? WHERE id = ?", (_now(tz), str(e)[:200], sid))
            con.commit()
            return
        with con:
            con.execute("DELETE FROM events WHERE source_id = ?", (sid,))
            con.executemany(
                "INSERT INTO events (source_id, start, end, allday, title, busy, location) VALUES (?, ?, ?, ?, ?, ?, ?)",
                [(sid, e["start"], e["end"], int(e["allday"]), e["title"][:200], int(e["busy"]), e["location"]) for e in kept])
            now = _now(tz)
            con.execute("UPDATE sources SET fetched_at = ?, ok_at = ?, error = NULL, n_read = ?, n_kept = ? WHERE id = ?",
                        (now, now, len(events), len(kept), sid))
    finally:
        con.close()


def due_sources(con, tz):
    now = datetime.now(tz)
    out = []
    for row in con.execute("SELECT id, every_min, fetched_at FROM sources"):
        last = row["fetched_at"]
        if not last or datetime.fromisoformat(last) + timedelta(minutes=row["every_min"]) <= now:
            out.append(row["id"])
    return out


def start_scheduler(connect, data_dir, tz):
    """Ein Hintergrund-Thread je Container (Dateisperre, falls doch mehrere Worker laufen)."""
    if os.environ.get("PAAR_NO_SCHEDULER") == "1":
        return
    lock_file = open(os.path.join(data_dir, "abruf.lock"), "w")
    try:
        fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        lock_file.close()
        return

    def loop():
        time.sleep(5)
        while True:
            try:
                con = connect()
                ids = due_sources(con, tz)
                con.close()
                for sid in ids:
                    refresh(connect, sid, tz)
            except Exception as e:  # der Thread darf nie sterben
                print(f"Abruf: {type(e).__name__}: {e}", flush=True)
            time.sleep(60)

    threading.Thread(target=loop, name="abruf", daemon=True).start()
    start_scheduler.lock_file = lock_file  # Sperre offen halten
