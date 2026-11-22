"""Verwaltung auf dem Server.

    python manage.py add-user       Nutzer anlegen (der erste wird Admin)
    python manage.py set-password   Passwort eines Nutzers neu setzen (meldet seine Geräte ab)
    python manage.py backup         Sicherung nach /data/backups/ schreiben
"""

import getpass
import os
import secrets
import sqlite3
import sys
from datetime import datetime

os.environ.setdefault("PAAR_NO_SCHEDULER", "1")
from werkzeug.security import generate_password_hash  # noqa: E402

from app import COLORS, DATA_DIR, DB_PATH, connect  # noqa: E402  (legt die Datenbank an)


def ask_password():
    pw = getpass.getpass("Passwort: ")
    if len(pw) < 12:
        sys.exit("Abgebrochen: bitte mindestens 12 Zeichen.")
    if getpass.getpass("Passwort wiederholen: ") != pw:
        sys.exit("Abgebrochen: die Passwörter sind verschieden.")
    return pw


def add_user():
    con = connect()
    first = con.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
    username = input("Benutzername: ").strip()
    name = input("Anzeigename: ").strip() or username
    side = 1 if input("Spalte (l = links, r = rechts) [l]: ").strip().lower().startswith("r") else 0
    pw = ask_password()
    try:
        con.execute(
            "INSERT INTO users (username, name, color, side, is_admin, pw_hash, epoch) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (username, name, COLORS[side], side, 1 if first else 0, generate_password_hash(pw), secrets.token_hex(8)))
    except sqlite3.IntegrityError:
        sys.exit("Diesen Benutzernamen gibt es schon.")
    con.commit()
    print(f"Angelegt: {name}" + (" (Admin)" if first else ""))


def set_password():
    con = connect()
    username = input("Benutzername: ").strip()
    if not con.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
        sys.exit("Unbekannter Benutzer.")
    pw = ask_password()
    con.execute("UPDATE users SET pw_hash = ?, epoch = ? WHERE username = ?",
                (generate_password_hash(pw), secrets.token_hex(8), username))
    con.commit()
    print("Gespeichert. Alle Geräte dieses Nutzers müssen sich neu anmelden.")


def backup():
    target_dir = os.path.join(DATA_DIR, "backups")
    os.makedirs(target_dir, exist_ok=True)
    target = os.path.join(target_dir, datetime.now().strftime("paarkalender-%Y-%m-%d-%H%M.db"))
    src = sqlite3.connect(DB_PATH)
    dst = sqlite3.connect(target)
    src.backup(dst)
    dst.close()
    src.close()
    print(target)


COMMANDS = {"add-user": add_user, "set-password": set_password, "backup": backup}

if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in COMMANDS:
        sys.exit(__doc__)
    COMMANDS[sys.argv[1]]()
