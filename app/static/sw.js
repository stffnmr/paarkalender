'use strict';

// Service Worker des Paarkalenders: nur damit Android die Seite als App installiert. Kein Offline-Zwischenspeicher –
// Termine kommen immer frisch vom Server.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
