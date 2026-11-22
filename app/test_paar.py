"""Tests: ICS lesen, Regeln, API (Anmeldung, gemeinsame Termine, Quellen, Rechte)."""

import os
import secrets
import tempfile
import unittest
from datetime import date
from unittest import mock
from zoneinfo import ZoneInfo

_tmp = tempfile.mkdtemp()
os.environ["PAAR_DATA"] = _tmp
os.environ["PAAR_NO_SCHEDULER"] = "1"
os.environ["PAAR_SECURE_COOKIE"] = "0"

import app as paar  # noqa: E402
import quellen  # noqa: E402
from werkzeug.security import generate_password_hash  # noqa: E402

TZ = ZoneInfo("Europe/Berlin")

ICS = b"""BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Test//DE
BEGIN:VEVENT
UID:a1
DTSTART;TZID=Europe/Berlin:20261123T133000
DTEND;TZID=Europe/Berlin:20261123T153000
SUMMARY:Konferenz
CATEGORIES:Dienstlich
END:VEVENT
BEGIN:VEVENT
UID:a2
DTSTART;TZID=Europe/Berlin:20261123T080000
DTEND;TZID=Europe/Berlin:20261123T113000
SUMMARY:Vertretung 7b
CATEGORIES:Dienstlich
END:VEVENT
BEGIN:VEVENT
UID:a3
DTSTART:20261126T180000Z
DTEND:20261126T203000Z
SUMMARY:Chorprobe
CATEGORIES:Privat
RRULE:FREQ=WEEKLY;COUNT=3
END:VEVENT
BEGIN:VEVENT
UID:a4
DTSTART;VALUE=DATE:20261128
DTEND;VALUE=DATE:20261130
SUMMARY:Wochenende weg
END:VEVENT
BEGIN:VEVENT
UID:a5
DTSTART;TZID=Europe/Berlin:20261124T100000
DTEND;TZID=Europe/Berlin:20261124T110000
SUMMARY:Abgesagt
STATUS:CANCELLED
END:VEVENT
END:VCALENDAR
"""

SCHULE = {
    "rules": [
        {"if": {"category": "Privat"}, "then": "show"},
        {"if": {"category": "Dienstlich", "end_before": "14:00"}, "then": "hide"},
        {"if": {"category": "Dienstlich"}, "then": "busy", "label": "Schule"},
    ],
    "default": "busy",
}


class ParseTest(unittest.TestCase):
    def setUp(self):
        self.events = quellen.parse(ICS, date(2026, 11, 1), date(2027, 1, 1), TZ)

    def test_recurrence_timezone_allday_cancelled(self):
        titles = [e["title"] for e in self.events]
        self.assertEqual(titles.count("Chorprobe"), 3)
        self.assertNotIn("Abgesagt", titles)
        chor = [e for e in self.events if e["title"] == "Chorprobe"][0]
        self.assertEqual(chor["start"], "2026-11-26T19:00")  # UTC → Ortszeit
        self.assertEqual(chor["end"], "2026-11-26T21:30")
        weg = [e for e in self.events if e["title"] == "Wochenende weg"][0]
        self.assertTrue(weg["allday"])
        self.assertEqual((weg["start"], weg["end"]), ("2026-11-28", "2026-11-30"))
        self.assertEqual(chor["categories"], ["Privat"])

    def test_rules(self):
        kept = quellen.apply(self.events, quellen.clean_rules(SCHULE))
        by_title = {e["title"]: e for e in kept}
        self.assertNotIn("Vertretung 7b", by_title)          # vormittags dienstlich: weg
        self.assertNotIn("Konferenz", by_title)               # nur als „Schule“ …
        self.assertTrue(by_title["Schule"]["busy"])
        self.assertEqual(by_title["Schule"]["start"], "2026-11-23T13:30")
        self.assertFalse(by_title["Chorprobe"]["busy"])       # privat mit Titel
        self.assertTrue(by_title["Belegt"]["busy"])           # Rest: belegt

    def test_clean_rules_rejects_garbage(self):
        with self.assertRaises(quellen.SourceError):
            quellen.clean_rules({"rules": [{"if": {}, "then": "explode"}]})
        with self.assertRaises(quellen.SourceError):
            quellen.clean_rules({"rules": [{"if": {"end_before": "25:99"}, "then": "hide"}]})

    def test_urls(self):
        self.assertEqual(quellen.check_url("webcal://p.example.org/x.ics"), "https://p.example.org/x.ics")
        with self.assertRaises(quellen.SourceError):
            quellen.check_url("file:///etc/passwd")
        with self.assertRaises(quellen.SourceError):
            quellen._public_host("localhost")


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        con = paar.connect()
        con.execute("DELETE FROM users")
        for i, (u, side, admin) in enumerate([("steffen", 1, 1), ("eva", 0, 0)]):
            con.execute("INSERT INTO users (username, name, color, side, is_admin, pw_hash, epoch) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        (u, u.title(), paar.COLORS[i], side, admin, generate_password_hash("passwort-1234"), secrets.token_hex(8)))
        con.commit()
        con.close()

    def client(self, user):
        c = paar.app.test_client()
        c.get("/login")
        with c.session_transaction() as s:
            csrf = s["csrf"]
        r = c.post("/login", data={"csrf": csrf, "username": user, "password": "passwort-1234"})
        self.assertEqual(r.status_code, 302)
        return c

    def call(self, c, method, path, body=None):
        return c.open(path, method=method, json=body, headers={"X-Paar": "1"})

    def test_login_required_and_wrong_password(self):
        c = paar.app.test_client()
        self.assertEqual(c.get("/api/me").status_code, 401)
        c.get("/login")
        with c.session_transaction() as s:
            csrf = s["csrf"]
        r = c.post("/login", data={"csrf": csrf, "username": "eva", "password": "falsch"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(c.get("/api/me").status_code, 401)

    def test_session_is_permanent(self):
        c = self.client("eva")
        cookie = c.get_cookie("paar_session")
        self.assertIsNotNone(cookie.expires)

    def test_joint_crud_and_csrf_header(self):
        c = self.client("eva")
        body = {"title": "Kino", "date": "2026-11-20", "from": "20:15", "to": "22:30"}
        self.assertEqual(c.post("/api/joint", json=body).status_code, 403)  # ohne X-Paar
        r = self.call(c, "POST", "/api/joint", body)
        self.assertEqual(r.status_code, 201)
        eid = r.get_json()["id"]
        evs = self.call(c, "GET", "/api/events?from=2026-11-01&to=2026-12-01").get_json()["events"]
        ev = [e for e in evs if e["id"] == eid][0]
        self.assertEqual((ev["who"], ev["start"], ev["editable"]), ("j", "2026-11-20T20:15", True))
        self.assertEqual(self.call(c, "PUT", f"/api/joint/{eid}", {**body, "allday": True}).status_code, 200)
        self.assertEqual(self.call(c, "DELETE", f"/api/joint/{eid}").status_code, 200)

    def test_sources_privacy(self):
        s = self.client("steffen")
        e = self.client("eva")
        with mock.patch.object(quellen, "fetch", return_value=ICS), mock.patch.object(quellen, "_public_host"):
            r = self.call(s, "POST", "/api/sources", {"name": "Schulplaner", "url": "https://planer.example.org/ics/geheim.ics", "rules": SCHULE})
        self.assertEqual(r.status_code, 201, r.get_json())
        src = r.get_json()["source"]
        self.assertIsNone(src["error"])
        # Eva sieht Namen und Stand, aber weder Link noch Regeln – und darf nichts ändern
        theirs = [x for x in self.call(e, "GET", "/api/sources").get_json()["sources"] if x["id"] == src["id"]][0]
        self.assertNotIn("url", theirs)
        self.assertNotIn("rules", theirs)
        self.assertEqual(self.call(e, "DELETE", f"/api/sources/{src['id']}").status_code, 403)
        # Ausgeblendetes ist gar nicht gespeichert
        con = paar.connect()
        titles = [r["title"] for r in con.execute("SELECT title FROM events WHERE source_id = ?", (src["id"],))]
        con.close()
        self.assertNotIn("Vertretung 7b", titles)
        self.assertNotIn("Konferenz", titles)
        self.assertIn("Schule", titles)
        evs = self.call(e, "GET", "/api/events?from=2026-11-01&to=2026-12-01").get_json()["events"]
        self.assertTrue(any(x["title"] == "Chorprobe" and x["who"] != "j" for x in evs))

    def test_admin_only_user_management(self):
        e = self.client("eva")
        self.assertEqual(self.call(e, "GET", "/api/users").status_code, 403)
        self.assertEqual(self.call(e, "POST", "/api/users", {"username": "x", "name": "X", "password": "passwort-1234"}).status_code, 403)
        s = self.client("steffen")
        r = self.call(s, "POST", "/api/users", {"username": "gast", "name": "Gast", "password": "kurz"})
        self.assertEqual(r.status_code, 400)

    def test_password_change_logs_out_other_devices(self):
        a = self.client("eva")
        b = self.client("eva")
        eva_id = self.call(a, "GET", "/api/me").get_json()["me"]["id"]
        r = self.call(a, "PUT", f"/api/users/{eva_id}", {"password": "neues-passwort-99", "current_password": "falsch"})
        self.assertEqual(r.status_code, 400)
        r = self.call(a, "PUT", f"/api/users/{eva_id}", {"password": "neues-passwort-99", "current_password": "passwort-1234"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.call(a, "GET", "/api/me").status_code, 200)   # dieses Gerät bleibt angemeldet
        self.assertEqual(self.call(b, "GET", "/api/me").status_code, 401)   # das andere nicht
        con = paar.connect()
        con.execute("UPDATE users SET pw_hash = ? WHERE username = 'eva'", (generate_password_hash("passwort-1234"),))
        con.commit()
        con.close()


if __name__ == "__main__":
    unittest.main()
