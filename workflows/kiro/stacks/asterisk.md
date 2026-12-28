# Stack-Pack: Asterisk (PJSIP, Dialplan, ARI, SIPp)

Gilt, wenn `.DTG-Factory/steering/tech.md` unter „Stack-Packs" `asterisk` nennt oder die Aufgabe Dialplan, PJSIP, Voicemail, ARI oder SIPp-Szenarien berührt (`extensions*.conf`, `pjsip*.conf`, `*.xml` unter `sipp/`).

Version zuerst feststellen (`tech.md`, `asterisk -V`) und in der Dokumentation genau dieser Version nachsehen. Beispiele im Netz nutzen oft das entfernte `chan_sip` oder alte Anwendungen.

## Dialplan
- Getrennte Kontexte für intern, Amt eingehend, Amt abgehend. Aus dem Kontext für eingehende Rufe darf kein Weg nach außen führen (Gebührenbetrug).
- Nummern, Namen und andere Werte von außen sind nicht vertrauenswürdig: mit `FILTER()` säubern, bevor sie in `Dial`, `System`, `AGI`, SQL oder Dateinamen landen.
- Muster so eng wie möglich, `_X.` und `_.` vermeiden. Welches Muster gewinnt, zeigt `dialplan show <nummer>@<kontext>`.
- Jeder Zweig hat ein Ende: besetzt, keine Antwort, nicht erreichbar, ungültige Eingabe, Zeitüberschreitung, aufgelegt. `DIALSTATUS` auswerten.
- **Notruf** hat Vorrang vor allem: direkt auf die Leitung, unabhängig von Sperren, Zeitsteuerung, Datenbank, ARI und eigenen Diensten. Jede Änderung an abgehenden Rufen prüft ihn mit, nur im Test, nie mit einem echten Anruf.

## PJSIP
- Endpoint, AOR, Auth und Transport passen zusammen (`pjsip show endpoint <name>`). Bei Amtsleitungen zusätzlich Registrierung und Zuordnung eingehender Rufe (`identify`).
- Hinter NAT: `external_media_address`, `external_signaling_address`, `local_net`, meist `direct_media=no`. Einseitiger Ton ist fast immer NAT oder Firewall.
- Codecs bewusst festlegen (in Deutschland `alaw`, dazu `g722`), DTMF nach RFC 4733 (`dtmf_mode=rfc4733`).
- Verschlüsselung: TLS für Signalisierung und SRTP (`media_encryption=sdes`) gehören zusammen, und der Ausfall muss geregelt sein.
- Änderungen an Transports ignoriert `pjsip reload`, solange `allow_reload=no` gilt (Standard). Dann ist ein Neustart nötig, und das Ausrollen muss es so vorsehen.

## ARI
- Fällt die Anwendung aus, geht der Ruf im Dialplan weiter: nach `Stasis()` immer einen Rückfallweg vorsehen und `STASISSTATUS` prüfen.
- Verbindung verloren heißt Ereignisse verloren: nach dem Wiederverbinden Kanäle und Bridges über REST neu abgleichen.
- Der Anrufer kann jederzeit auflegen. Antworten mit 404 auf Kanal oder Wiedergabe sind normal, Bridges und Aufnahmen trotzdem aufräumen.
- Nur an lokale Adresse binden, eigener Benutzer je Dienst.

## Ansagen und Aufnahmen
- Format für schmalbandige Wiedergabe: mono, 8 kHz, 16 Bit (`ffmpeg -ar 8000 -ac 1`). Fehlende Datei testen: Der Ruf darf nicht abbrechen.
- Aufnahmen, Rufnummern und Namen sind personenbezogen: nicht ins Repo, nicht in Logs oder Testberichte.

## Prüfen im Job (ohne Telefone)
- Asterisk mit der gerenderten Repo-Konfiguration in eigenem Verzeichnis und auf freien Ports starten (`asterisk -C <asterisk.conf> -f`). Startprotokoll auf `ERROR` und `WARNING` durchsehen: Kaputte Zeilen verhindern den Start oft nicht.
- `asterisk -rx "<befehl>"` meldet auch bei Unsinn oft Erfolg. Die Ausgabe prüfen, nicht den Exit-Code.
- Anrufe mit SIPp, Anrufer und Angerufener als eigene Szenarien. SIP- und RTP-Ports je Lauf getrennt, sonst stören sich parallele Tests.
- Vorhandene Testhelfer des Projekts benutzen, keinen zweiten Prüfstand bauen.
- Beleg ist, was beim Teilnehmer ankommt: Antwortcode, klingelndes Ziel, angezeigte Nummer, abgespielte Datei, Eintrag in Voicemail oder Datenbank. Ein `200 OK` allein beweist keinen richtigen Weg.
- Immer auch: Anrufer legt mitten drin auf, Ziel besetzt, Ziel nicht registriert, zwei Anrufe gleichzeitig, eigener Dienst aus.
- Nur am echten Gerät prüfbar (Tonqualität, DECT, Display, echte Leitung): „offen, Mensch“ mit Anleitung.

Quellen: https://docs.asterisk.org/ · https://sipp.readthedocs.io/
