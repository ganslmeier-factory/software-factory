# Stack-Pack: Ansible

Gilt, wenn `.DTG-Factory/steering/tech.md` unter „Stack-Packs" `ansible` nennt oder die Aufgabe Rollen, Playbooks oder Inventare berührt (`ansible.cfg`, `roles/`, `site.yml`).

## Regeln
- Idempotent: Der zweite Lauf meldet `changed=0`. `command` und `shell` nur ohne passendes Modul, dann mit `changed_when` und `creates` oder eigener Vorprüfung.
- Module mit vollem Namen (`ansible.builtin.template`). Collections mit Version in `requirements.yml`.
- Rechte immer angeben (`owner`, `group`, `mode` in Anführungszeichen). Dateien mit Geheimnissen `0600` bzw. `0640`, dazu `no_log: true` an jeder Aufgabe, die sie anfasst.
- Geheimnisse nur aus Vault. Nie ein Vault-Passwort suchen, erfragen oder einen echten Wert in Tests verwenden.
- Eingaben am Anfang der Rolle prüfen (`ansible.builtin.assert` mit verständlicher `fail_msg`), bevor sich etwas ändert. Prüfe den Inhalt, nicht nur, ob die Variable da ist.
- Konfiguration vor dem Übernehmen prüfen (`validate:` an `template`/`copy`, z. B. `visudo -cf %s`), Dienste über Handler neu laden. Neu laden vor neu starten, wenn der Dienst es kann.
- Variablen einer Rolle mit Rollennamen beginnen lassen, Standardwerte in `defaults/`, in `argument_specs` beschreiben.

## Fallen
- Jinja2 liefert ohne native Typen Text. Listen und Zahlen für JSON oder YAML mit `to_json` bzw. `to_nice_yaml` ausgeben und im Test den **Typ** des Ergebnisses prüfen, nicht nur, dass die Datei entsteht. Verhalten ändert sich zwischen Versionen von ansible-core: gegen die Version aus der Lock-Datei testen.
- `when:` und `failed_when:` brauchen echte Wahrheitswerte (`| bool`).
- `--check` führt `command` und `shell` nicht aus. Nachfolgende Aufgaben dürfen dann nicht über fehlende Ergebnisse stolpern.
- Handler laufen erst am Ende und gar nicht, wenn vorher etwas scheitert.

## Prüfen im Job (ohne echte Ziele)
- `ansible-lint`, `ansible-playbook --syntax-check`, `ansible-inventory --graph`.
- Vorlagen mit dem Inventar rendern und das Ergebnis mit dem Programm prüfen, das es später liest.
- Rolle oder einzelne `tasks`-Datei gegen `localhost` mit `connection: local` und Zielordner in `/tmp`; zweimal laufen lassen, zweiter Lauf ohne Änderung; mit falscher Eingabe muss sie vor der ersten Änderung abbrechen.
- Nie gegen Hosts aus einem echten Inventar ausführen.
- Galaxy antwortet nicht: Störung von außen, kein Fehler der Rolle.

Quellen: https://docs.ansible.com/ansible/latest/ · https://ansible.readthedocs.io/projects/lint/
