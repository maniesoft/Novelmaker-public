# Plan: Feedback verarbeiten

Stand: 30.11.2026 · zur Besprechung am 01.12.2026 · noch nicht umgesetzt

## Ziel

Feedback zu einem Kapitel – aus dem eigenen Review-Chat oder von einer externen KI – soll ohne Umweg über Snippets
in konkrete, einzeln prüfbare Änderungen im Text übersetzt werden: „Feedback für Kapitel 2 verarbeiten“ →
Novelmaker findet die betroffenen Stellen und schlägt dort ein, zwei neue Sätze vor („mit Bleistift“), die man
übernehmen, neu generieren, bearbeiten oder ablehnen kann. Größere Punkte werden zu Beats oder Notizen.

Randbedingung: Es muss token-sparsam sein. Es darf nicht jedes Mal das ganze Kapitel (oder mehr) durch die KI laufen,
um drei Sätze zu korrigieren.

## Grundidee: Diff statt Neuschreiben

- Das Kapitel geht **genau einmal** an die KI – nur um Stellen zu finden und Vorschläge zu machen.
- Die KI liefert **nur Fundstellen + neue Sätze** zurück, nie das ganze Kapitel. (Ausgabe-Tokens sind bei fast allen
  Anbietern deutlich teurer als Eingabe-Tokens; außerdem muss man sonst selbst suchen, was sich geändert hat.)
- Alles danach (eine Stelle neu generieren, umformulieren) arbeitet **lokal**: Absatz plus ein paar hundert Wörter
  drumherum.

## Ablauf aus Nutzersicht

1. **Feedback rein**
   - Panel „Feedback verarbeiten“ beim Kapitel (Bereich: Kapitel oder ausgewählte Szenen).
   - Quelle: einfügen (externe KI), oder im Chat an einer Antwort „Feedback verarbeiten“ – neben den vorhandenen
     Aktionen „Als Snippet speichern“ / „Als Beats einfügen“ (`web/src/pages/ChatPage.tsx:289`). Ein Snippet als
     Quelle geht auch.

2. **Punkte auswählen** (billig, ohne Kapiteltext)
   - Die KI zerlegt nur das Feedback in einzelne, umsetzbare Punkte; bei Alternativen werden die Richtungen getrennt
     („Enrico spricht Nakamura direkt an“ *oder* „zeigen, warum man nicht mit ihm spricht“).
   - Pro Punkt: ✓ annehmen / ✗ ablehnen / Richtung wählen / eigene Anmerkung dazuschreiben.
   - Grund: Die Richtung ist eine Autorenentscheidung, und Review-Feedback (gerade das „Ehrliche Review“ mit
     betrunkener Leser-Persona) ist nicht immer richtig. Abgewählte Punkte kosten im nächsten Schritt nichts.
   - Ist das Feedback schon eine nummerierte Liste, kann dieser Schritt auch ohne KI auskommen (lokal zerlegen).

3. **Stellen finden & Vorschläge machen** (der einzige große Aufruf)
   - Eingabe: Kapiteltext mit Absatznummern + ausgewählte Punkte + Kodex der vorkommenden Figuren (vorhandener
     Matcher/Budget) + ggf. Roman-Zusammenfassung statt vorheriger Kapitel.
   - Ausgabe: Liste von Vorschlägen, z. B.

     ```
     Punkt 2 · Ersetzen · Absatz 14
       alt: »Er sah zu Nakamura hinüber und sagte zu Lisa, dass er …«
       neu: »Nakamura-san«, sagte Enrico und hielt seinem Blick stand, »Sie …«
     Punkt 2 · Einfügen nach · Absatz 15
       neu: …
     Punkt 4 · Beat · vor Absatz 22
       „Zeigen, dass Lisa die Lüge bemerkt, ohne es auszusprechen.“
     Punkt 5 · Hinweis (kein Textvorschlag)
       „Tempo im Mittelteil – strukturell, nicht auf Satzebene lösbar.“
     ```

4. **Im Editor mit Bleistift**
   - Betroffene Stelle markiert (Bleistift-Unterstreichung + Symbol am Rand). Klick → Popover mit dem neuen Text und
     **Übernehmen · Neu generieren (optional mit Zusatzanweisung) · Bearbeiten · Ablehnen**.
   - Seitenliste aller Vorschläge, gruppiert nach Feedback-Punkt, Klick springt zur Stelle; „Alle von Punkt 2
     übernehmen“.
   - Beats und Hinweise werden beim Übernehmen echte Beat- bzw. Notiz-Blöcke und laufen dann durch den normalen
     Beat→Prosa-Ablauf.

## Token-Rechnung

Kapitel mit 5.000 Wörtern, Novelmaker schätzt grob 1,8 Tokens/Wort (`shared/src/tokens.ts`):

| Schritt | Eingabe | Ausgabe |
|---|---|---|
| 2 · Punkte extrahieren | nur Feedback, ~3k | ~0,5k |
| 3 · Stellen + Vorschläge | Kapitel mit Nummern + Punkte + Kodex, ~14k | ~2k (nur Fundstellen und neue Sätze) |
| Eine Stelle neu generieren | Stelle + 300 Wörter davor / 150 danach + Anweisung, ~1,5–2k | ~0,2k |
| Einen Punkt neu planen | nur die betroffenen Szenen, nicht das Kapitel | klein |
| *Zum Vergleich: Kapitel komplett neu schreiben* | *~14k* | *~9k* |

Die 300/150 Wörter sind bereits die Voreinstellung des Prompt-Typs „Text bearbeiten“ (`shared/src/blocks.ts`,
`textBefore`/`textAfter` für `EDIT`) – „Neu generieren“ ist damit von Haus aus günstig.

Weitere Stellschrauben:
- Modelle trennen: Schritt 3 mit einem starken Analyse-Modell, Einzelstellen mit dem bevorzugten Prosa-Modell.
  Bei Reasoning-Modellen in Schritt 3 auf den Denk-Anteil achten (`reasoningReserve`).
- Obergrenze für die Zahl der Vorschläge (z. B. 15) – im Prompt und beim Einlesen.
- Abgelehnte Vorschläge speichern und beim nächsten Lauf als kurze Liste mitgeben („bereits entschieden“), damit sie
  nicht wieder auftauchen.
- **Externe KI ohne API-Kosten:** „Prompt kopieren“ (gerendert über die vorhandene Vorschau `/api/preview`) → im
  eigenen Chat-Abo ausführen → Antwort einfügen. Läuft durch denselben Parser wie die interne Generierung.
- Die vorhandene Kostenschätzung (`useCostEstimate`) zeigt vor jedem Schritt den echten Preis für das gewählte Modell.

## Technische Umsetzung

### Datenmodell

Vorschläge liegen **nicht** im Szenentext (ProseMirror-JSON), sondern in eigenen Tabellen. Vorteile: zählen nicht zur
Wortzahl, landen nicht im Export oder im KI-Kontext, Ablehnen lässt den Text unberührt, kein Aufräumen nötig.

Neue Tabellen in `server/src/db.ts` (Schema + `migrate`):

```sql
CREATE TABLE IF NOT EXISTS revisions (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT,               -- Bereich: Kapitel …
  scene_ids TEXT NOT NULL,       -- … bzw. ausgewählte Szenen (JSON)
  source TEXT NOT NULL,          -- 'paste' | 'chat' | 'snippet'
  source_ref TEXT,               -- Chat-Nachricht / Snippet-ID
  feedback TEXT NOT NULL,        -- Original-Feedback
  points TEXT NOT NULL,          -- JSON: [{ no, text, options?, choice?, decision, note }]
  paragraph_map TEXT,            -- JSON: Absatznummer → { sceneId, index, hash } zum Zeitpunkt der Planung
  log_id TEXT,                   -- generation_logs des Planungsaufrufs
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS revision_items (
  id TEXT PRIMARY KEY,
  revision_id TEXT NOT NULL REFERENCES revisions(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL,
  point_no INTEGER,
  kind TEXT NOT NULL,            -- 'text' | 'beat' | 'note'
  para_hint INTEGER,             -- Absatznummer laut KI (nur Hinweis)
  old_text TEXT NOT NULL,        -- wörtliches Zitat (Anker); bei Einfügen: der Satz davor
  new_text TEXT NOT NULL,
  reason TEXT NOT NULL,          -- kurze Begründung / Anweisung, Bezug zum Punkt
  status TEXT NOT NULL,          -- 'open' | 'accepted' | 'rejected' | 'stale'
  sort_order INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

Typen dazu in `shared/src/types.ts` (`Revision`, `RevisionPoint`, `RevisionItem`).

**Vereinfachung:** Alle Textänderungen sind intern `alt → neu`:
- Ersetzen: `alt` → `neu`
- Streichen: `alt` → `''`
- Einfügen nach Satz X: `X` → `X + ' ' + neu` (die Anzeige erkennt am gemeinsamen Anfang, dass nur etwas dazukommt)

Damit gibt es nur drei Arten: `text`, `beat`, `note`.

### Kapiteltext mit Absatznummern

- Neue Funktion in `shared/src/doc.ts` (o. ä.): Szenen eines Kapitels → nummerierter Klartext.
  - Nur Manuskripttext: Absätze und Überschriften, Absätze in eingeblendeten Rahmen; **keine** Beats, Notizen,
    ausgeblendeten Rahmen (gleiche Regeln wie `docToPlainText`). Szenen mit `hideFromAI` auslassen.
  - Durchlaufende Nummern über das Kapitel, Szenen mit Kopfzeile: `## Szene 2: Titel` / `[14] Er sah zu …`.
  - Gleichzeitig die Zuordnung Nummer → `{ sceneId, Pfad/Index, Hash }` erzeugen und in `revisions.paragraph_map`
    speichern.
- Kosten der Nummern: ~3 Tokens pro Absatz (100 Absätze ≈ 300 Tokens) – vernachlässigbar, verbessert die Verankerung
  stark.

### Prompts

- Zwei neue eingebaute Prompts in `shared/src/builtin.ts`, in allen sechs Sprachen (de, en, es, uk, it, fr), in der
  Prompt-Werkstatt anpassbar:
  - `feedback-points` – Feedback → nummerierte Punkte (mit Alternativen).
  - `feedback-plan` – nummeriertes Kapitel + gewählte Punkte (+ abgelehnte Vorschläge) → Vorschläge.
- Das **Antwortformat** von `feedback-plan` ist maschinenlesbar und darf beim Anpassen nicht kaputtgehen: entweder als
  fester, nicht editierbarer Teil, oder mit Prüfung + Warnung (wie die vorhandenen `RenderWarning`s).
- Inhaltliche Leitplanken im Prompt:
  - höchstens N Vorschläge, lieber wenige gezielte;
  - `alt` muss ein **wörtliches** Zitat aus genau einem Absatz sein, ganze Sätze, mind. ~6 Wörter, ohne Auslassungen;
  - jeder Vorschlag nennt seinen Punkt;
  - „kein Textvorschlag – nur Hinweis“ ist ausdrücklich erlaubt (Strukturkritik);
  - zeigen statt erklären – keine erklärenden Zusatzsätze, um Kritik zu „reparieren“;
  - Stimme, Zeitform und Perspektive der Szene beibehalten (Romaneinstellungen sind ohnehin im Kontext).
- Datenzugang für die Vorlage: neue Felder in den Prompt-Daten (`shared/src/template/data.ts`,
  `server/src/services/promptdata.ts`), z. B. nummerierter Kapiteltext und Punkte, plus ein neuer
  `GenerateRequest.kind` (z. B. `'revision'`) mit `revisionId`. Details beim Umsetzen klären.

### Antwortformat und Parser

Vorschlag: zeilenbasiert statt JSON. JSON bricht bei Prosa mit Anführungszeichen und bei kleineren lokalen Modellen
öfter, und `response_format` wird nicht von allen Anbietern über OpenRouter unterstützt. Schlüsselwörter
sprachneutral (wie bei den Backup-Gründen), damit ein Parser für alle Sprachen reicht:

```
@@ 2 | text | 14
OLD: Er sah zu Nakamura hinüber und sagte zu Lisa, dass er ihm nicht traue.
NEW: »Nakamura-san«, sagte Enrico und hielt seinem Blick stand, »ich traue Ihnen nicht.«
WHY: Direkte Ansprache statt über ihn zu reden.
@@ 4 | beat | 22
NEW: Zeigen, dass Lisa die Lüge bemerkt, ohne es auszusprechen.
WHY: …
@@ 5 | note
NEW: Tempo im Mittelteil …
```

Parser (in `shared/`, damit Server und Tests ihn nutzen):
- tolerant: Groß/Kleinschreibung, Markdown-Codezäune, `**`-Fettungen, Aufzählungszeichen, fehlende `WHY`-Zeilen;
- mehrzeiliges `NEW` bis zum nächsten Schlüssel / `@@`;
- unvollständige Blöcke verwerfen und als Warnung melden statt abzubrechen;
- Obergrenze an Vorschlägen durchsetzen.

### Verankerung (Stellen im Text finden)

Keine Zeichenpositionen von der KI – nur **Absatznummer (Hinweis) + wörtliches Zitat**.

- Normalisieren (Text und Zitat gleich): alle Anführungszeichen-Varianten (»«„“”"‚‘’') auf ein Zeichen, Gedankenstriche
  und Bindestriche vereinheitlichen, `…` ↔ `...`, Leerraum zusammenfassen, Unicode NFC. Dabei eine Indexabbildung auf
  den Originaltext mitführen.
- Suchreihenfolge: angegebener Absatz → Nachbarn ±3 → alle Absätze des Bereichs.
- Mehrere Treffer: den nächsten zum Hinweis nehmen; ohne eindeutigen Favoriten → `stale`.
- Kein exakter Treffer: unscharfe Suche nur im angegebenen Absatz (Wort-Ähnlichkeit ≥ ~0,85), als „unsicher“
  kennzeichnen.
- Nicht gefunden → `stale`: „Stelle nicht gefunden – im Text markieren“ (Nutzer markiert, Anker wird übernommen).
- Gemeinsame Funktion in `shared/` (z. B. `shared/src/anchor.ts`): der Server prüft beim Einlesen direkt gegen den
  gespeicherten Szenentext (sofort `stale` markieren), der Editor nutzt dieselbe Funktion gegen den Live-Stand.
- Vorbild für „Text hat sich geändert, Original neu suchen“: `web/src/editor/RewritePanel.tsx:98`.

### Anzeige im Editor

- Neues ProseMirror-Plugin in `web/src/editor/` nach dem Muster der Kodex-Hervorhebung
  (`web/src/editor/extensions.ts:277`): `DecorationSet` aus den offenen Vorschlägen der Szene.
  - Ersetzen/Streichen: Inline-Dekoration auf dem alten Text (Klasse z. B. `revision-old`) + Widget mit Bleistift.
  - Einfügen: Widget hinter dem Anker-Satz, neuer Text ausgegraut als Vorschau.
  - Beat: Widget zwischen den Blöcken.
  - Optionaler Umschalter „Änderungen im Text zeigen“ (alt durchgestrichen, neu farbig) – wie Änderungsverfolgung.
- Während der Editor offen ist: Dekorationen über `tr.mapping` mitführen; zerstört eine Bearbeitung den Anker, wird
  der Vorschlag in der Anzeige `stale`. Neu verankern beim Laden und wenn sich die Vorschläge ändern.
- Seitenliste (Panel) mit allen Vorschlägen, gruppiert nach Punkt, Filter nach Status.
- Achtung Manuskriptansicht: Szenen-Editoren werden nur geladen, wenn sie sichtbar sind (`LazyScene` in
  `web/src/pages/WritePage.tsx`). Übernehmen aus dem Panel heißt daher: erst zur Stelle springen (Editor wird
  geladen), dann im Editor anwenden. Dafür eine kleine Registry offener Editoren nach `sceneId`, ähnlich
  `registerSaver` in `web/src/editor/scope.ts`.

### Aktionen

| Aktion | Umsetzung |
|---|---|
| Übernehmen | Sicherungsstand (`snapshotBeforeAI`, einmal pro Szene und Sammelaktion) + Ersetzen im Editor wie in `RewritePanel` → Undo funktioniert. Status `accepted`. |
| Alle eines Punkts übernehmen | Dasselbe in einem Durchgang, ein Sicherungsstand. |
| Neu generieren | Vorhandener Prompt „Eigene Anweisung“ (`shared/src/builtin.ts:494`), `selection` = verankerter alter Text, Anweisung = Punkt + Begründung + optionale Zusatzanweisung. Neues Ergebnis ersetzt `new_text`. |
| Als Variante ablegen | `stashInFrame` (vorhanden). |
| Bearbeiten | `new_text` direkt im Popover ändern. |
| Ablehnen | Status `rejected` (bleibt gespeichert, geht als „bereits entschieden“ in spätere Läufe). |
| Beat übernehmen | `beatNode` an der Blockgrenze einfügen (`shared/src/doc.ts:169`). |
| Hinweis übernehmen | Notiz-Block (`hiddenNote`) an der Stelle oder am Szenenanfang. |
| Punkt neu planen | `feedback-plan` nur für diesen Punkt und nur mit den Szenen, in denen er Vorschläge hat. |

**Wichtig – zusammenhängende Änderungen:** Wenn Enrico in Absatz 14 Nakamura direkt anspricht, stimmt Absatz 15
(„er traute sich nicht, ihn anzusprechen“) nicht mehr. Deshalb Vorschläge pro Punkt gruppieren und „Punkt neu
planen“ anbieten, nicht nur Einzelsätze neu generieren. Beim Einzelstellen-Neugenerieren die anderen Vorschläge
desselben Punkts als Kontext mitgeben.

### Ablauf intern (Generierung und Einlesen)

- Generierung über die vorhandene Streaming-Infrastruktur (`/api/generate`, `useGen`, `generation_logs`) mit neuem
  `kind`.
- Nach dem Streamen schickt der Client die Rohantwort an einen Einlese-Endpunkt. **Derselbe Endpunkt** nimmt auch
  die eingefügte Antwort einer externen KI an.

API-Skizze (neue Datei `server/src/routes/revisions.ts`, Repo `server/src/repo/revisions.ts`):

```
POST   /api/novels/:novelId/revisions        { chapterId | sceneIds, feedback, source, sourceRef } → Revision
GET    /api/chapters/:chapterId/revisions     → Revision[]
GET    /api/revisions/:id                     → Revision + Items
PATCH  /api/revisions/:id                     { points }            (Entscheidungen zu Punkten)
POST   /api/revisions/:id/points/import       { text }              (Antwort von feedback-points einlesen)
POST   /api/revisions/:id/items/import        { text, pointNos? }   (Antwort von feedback-plan einlesen, verankern)
PATCH  /api/revision-items/:id                { status, newText, oldText }
DELETE /api/revisions/:id
```

### Oberfläche

- Panel „Feedback verarbeiten“ (neue Datei, z. B. `web/src/pages/RevisionPanel.tsx`), erreichbar aus der
  Kapitel-/Szenenansicht. Schritte: Feedback → Punkte → Vorschläge, mit Modell- und Prompt-Auswahl wie in den
  anderen KI-Panels (`web/src/components/ai.tsx`: `ModelPicker`, `PromptPicker`, `CostLine`, `PreviewButton`).
- Knopf „Prompt kopieren“ / Feld „Antwort einfügen“ für externe KIs.
- Chat: Menüeintrag „Feedback verarbeiten“ an Antworten (`web/src/pages/ChatPage.tsx`).
- Neue Oberflächentexte über `t()` und in allen Sprachdateien (`shared/src/i18n/locales/*.json`,
  `scripts/i18n-check.mjs`).

### Tests

- `shared/test/anchor.test.ts`: Normalisierung (Anführungszeichen, Striche, Leerraum), Mehrfachtreffer,
  unscharfer Treffer, nicht gefunden.
- `shared/test/revision-parse.test.ts`: unordentliche Modellantworten (Codezäune, Fettungen, fehlende Felder,
  mehrzeiliges NEW, zu viele Vorschläge).
- `shared/test/doc.test.ts`: nummerierter Kapiteltext (Beats/Notizen/ausgeblendete Rahmen ausgelassen, Zuordnung
  korrekt).
- `server/test/api.test.ts`: Revision anlegen, Antwort einlesen, `stale` bei fehlendem Zitat, Löschen kaskadiert.

## Grenzen und Risiken

- **Strukturkritik** (Tempo, Aufbau, „Szene 3 ist überflüssig“) lässt sich nicht mit Satzänderungen lösen → Hinweise
  oder Beats, keine Bleistift-Vorschläge.
- **„Reparieren durch Erklären“:** Modelle neigen dazu, Kritik mit erklärenden Sätzen zu beantworten (Telling).
  Gegenmittel: Obergrenze, „kein Vorschlag“ erlauben, Prompt-Leitplanken, Ablehnen ist billig.
- **Verankerung** scheitert, wenn das Modell Zitate „verbessert“ → Normalisierung, unscharfe Suche, manuelles
  Markieren als Rückfallebene.
- **Zusammenhängende Änderungen** (siehe oben) → Gruppierung pro Punkt.
- **Text ändert sich zwischen Planung und Übernahme** → Verankerung gegen den Live-Stand; `stale` statt falscher
  Ersetzung.
- **Widersprüchliches Feedback** → Schritt 2 (Punkte auswählen) fängt das ab.

## Etappen

1. **Grundversion** – testet, ob die Vorschläge gut genug sind
   - Nummerierter Kapiteltext, Prompt `feedback-plan`, Parser, Verankerung (`shared/`, mit Tests).
   - Tabellen + Routen + Repo.
   - Panel: Feedback einfügen → Schritt 3 direkt (ohne Punkte-Auswahl) → Liste mit alt/neu; Klick springt zur Stelle;
     Übernehmen/Ablehnen über die Logik aus `RewritePanel`.
   - Noch keine Dekorationen im Editor.
2. **Bleistift im Editor**
   - Dekorations-Plugin, Popover, Editor-Registry, Neu generieren (mit Zusatzanweisung), Bearbeiten, Beat/Notiz
     übernehmen, „Alle eines Punkts übernehmen“.
3. **Komfort und Sparen**
   - Schritt 2 (Punkte extrahieren und auswählen), „Punkt neu planen“, abgelehnte Vorschläge in Folgeläufe.
   - Chat-Aktion „Feedback verarbeiten“, „Prompt kopieren / Antwort einfügen“ für externe KIs.

## Offene Fragen für morgen

- Antwortformat: zeilenbasiert (Vorschlag) oder JSON?
- Wo sitzt das Panel: eigene Seite, Seitenleiste im Schreibmodus, oder im Kapitel-Kontextmenü?
- Bereich nur Kapitel, oder auch einzelne Szenen / mehrere Kapitel?
- Soll Schritt 2 (Punkte auswählen) gleich in Etappe 1, weil die Richtungsentscheidung so zentral ist?
- Prompt `feedback-plan` in der Werkstatt frei editierbar oder Format-Teil gesperrt?
- Sollen Vorschläge nach Abschluss (alles übernommen/abgelehnt) automatisch archiviert werden?
