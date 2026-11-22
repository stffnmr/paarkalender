# Paarkalender

Gemeinsame Monatsansicht (Kalender und Liste) für zwei Personen: links die eine, rechts die andere,
gemeinsame Termine über beide Spalten, allgemeine Termine (Müll, Ferien, Geburtstage) im Kalender.

- Jede Person hängt eigene Kalender-Links (ICS/webcal) an, z. B. Schulplaner, Google, iCloud.
- Regeln je Quelle entscheiden beim Abruf: mit Titel, nur „belegt“ (mit Ersatztitel) oder ausblenden.
  Ausgeblendetes wird nie gespeichert; Link und Regeln einer Quelle sieht nur ihr Besitzer.
- Gemeinsame Termine entstehen in der App.
- Anmeldung mit Benutzername/Passwort, das Gerät bleibt angemeldet (Sitzung 365 Tage, verlängert sich bei Nutzung).

## Betrieb

    cd /opt/paarkalender/app && docker compose up -d --build
    docker compose exec app python manage.py add-user        # erster Nutzer wird Admin
    docker compose exec app python manage.py backup

## Tests

    python -m unittest discover -s app
