# NotesDive 0.30.0 — UI-herontwerp "Focus"

Bouwopdracht voor de code. Doel: maximale ruimte voor het middenvlak. De linker zijbalk verdwijnt; navigatie gaat naar één slimme bovenbalk; lokale AI (Qwen + Whisper) krijgt een inklapbare balk rechts.

- Ontwerp (klikbaar, Play): https://claude.ai/artifact/XrPfgcdJQw1Euowv15A9qy — artboards `Focus`, `FocusProject`, `FocusZoek` en het onderdeel `AiPanel` zijn leidend. `Main`/`Project`/`Sidebar` zijn het eerdere voorstel en vervallen.
- Versie: 0.30.0 (minor: nieuwe layout, geen datamodelwijziging verwacht).
- Bestaande functionaliteit blijft; alleen plaats en presentatie veranderen. Waar dit document iets niet noemt: huidig gedrag behouden.

---

## 1. Layout

```
┌──────────────────────────────────────────────────────────────┬────┐
│ Bovenbalk 48px: [N] [tabs…] [+]   [⌘K zoek/vraag/doe]  [63] [+Notitie] │
├──────────────────────────────────────────────────────────────┤ AI │
│                                                              │ 48 │
│                Middenvlak (volle breedte)                    │ of │
│                                                              │340 │
└──────────────────────────────────────────────────────────────┴────┘
```

- Geen linker zijbalk meer (de huidige iconenbalk met SB/DS/SU, 69% e.d. vervalt).
- Geen grote paginatitel ("Home", "Minor SbD") en geen aparte zoekregel meer.
- Rechts: AI-balk, standaard ingeklapt (48px), open 340px. Open = duwt het middenvlak in (geen overlay).

## 2. Bovenbalk (48px, achtergrond `#F1EDE6`, onderrand `#E4DED4`)

Van links naar rechts, `flex-wrap` bij smalle vensters:

1. Logo-knop "N" (28×28, `#5C3D22`) → Home.
2. Projecttabs (inschuifbaar)
   - Tabs: `Home` + vastgezette projecten (nu: Minor SbD, Minor DS, Summa).
   - Inactief: kleurblokje (9px, radius 3) + korte naam (`SbD`, `DS`, `Summa`) + aantal open taken (11px, gedempt). `title` = volle naam.
   - Actief: witte achtergrond `#FFFDF9`, rand `inset 0 0 0 1px #E4DED4`, volle naam, en daarachter inline de subweergaven: `Overzicht · Bestanden · Taken · Links` (actieve sub: `#ECE5DA`).
   - Open-/dichtschuiven animeren (width/max-width transition ~150ms).
   - Wisselen van project behoudt de actieve subweergave (zit je in Bestanden, dan open je het volgende project ook in Bestanden).
   - `+`-knop: meer projecten / project zoeken (⌘P). Vastzetten door slepen; max. 3 vastgezet.
   - Sneltoetsen ⌘1…⌘4 voor de tabs (nice-to-have).
   - Projectkleuren: SbD `#B4436C`, DS `#B7791F`, Summa `#6B7A2A`. Kleur per project instelbaar maken als dat nog niet kan.
3. Omnibox-knop (flex 1, max 380px, gecentreerd): "Zoek, vraag of doe…", scope-chip (huidig project of "Overal"), `⌘K`.
4. Te controleren: inbox-icoon + badge `63` (aanklikbaar → lijst te controleren items / bronstatus). Vervangt de oranje waarschuwing "63 niet gecontroleerd".
5. Vrije schijfruimte: klein label "49 GB vrij" (12px) naast Te controleren. Zie 2a.
6. + Notitie (⌘N), maakt notitie in het actieve project.

RAM-%, Whisper-status en AI-knop staan niet in de bovenbalk; die zitten in de AI-strook. Schijfruimte staat wel in de bovenbalk, omdat die over de hele Mac gaat en niet alleen over de lokale AI.

### 2a. Vrije schijfruimte

- Toont de vrije ruimte op het volume met de NotesDive-data (`app.notesdive.desktop` in Application Support) als "X GB vrij", afgerond op hele GB. Verversen bij opstarten, elke 5 minuten en na een transcriptie of modeldownload; niet blokkerend.
- Kleur: gedempt (`#6F655C`) bij voldoende ruimte; oranje (`#B7791F`, tekst met voldoende contrast) onder 20 GB of 10% vrij; rood alleen onder 10 GB. Zonder icoon-only: het label is tekst, `aria-label` "Vrije schijfruimte: X GB".
- Klik opent een paneel met het verbruik van NotesDive zelf, per onderdeel: lokale AI (`local-ai`), Whisper-modellen (`models`), diarisatie (`diarization-models`, `diarization-venv`), back-ups (`app-backups`) en audio/transcripten. Plus het totaal en de vrije ruimte op de schijf.
- Acties in het paneel, elk met bevestiging die noemt wat verdwijnt en hoeveel ruimte het oplevert: oude back-ups opruimen (laatste N bewaren), ongebruikte Whisper-/Qwen-modellen verwijderen, verwerkte audiobestanden opruimen. Notities en de vault worden nooit vanuit dit paneel verwijderd.
- Whisper controleert vóór opname of transcriptie of er genoeg ruimte is (schatting op basis van duur/bestandsgrootte). Te weinig: niet-blokkerende melding met link naar het paneel, opname niet starten.
- Modeldownloads controleren vooraf de benodigde ruimte en melden het tekort in plaats van halverwege te falen.

## 3. ⌘K — zoek, vraag of doe

Modal bovenin (640px breed, 72px van boven, achtergrond dimmen). Esc of klik buiten = sluiten.

- Scope: standaard het actieve project (`@Minor SbD`), `@` om een ander project te kiezen; op Home = overal.
- Resultaatgroepen (met markering van de zoekterm):
  - Bestanden: titel-match én inhoud-match ("noemt 'dag 2'"), met project + gewijzigd.
  - Taken: met status.
  - Vragen & doen: `Vraag Qwen: "…"` (Tab), `> transcribeer` (Whisper-opname, transcript naar huidig project/bestand), `> taak` (nieuwe taak in project).
- Toetsen: ↵ openen · Tab = vraag Qwen · `>` = commando's · `@` = projectfilter · ↑↓ navigeren.
- Acties openen de AI-balk op de juiste tab (Qwen → Research, transcribeer → Whisper).

## 4. AI-balk rechts (Research + Whisper)

Ingeklapt (48px): Research-icoon (sparkle), Whisper-knop (microfoon + percentage van de lopende taak, blauw `#E3EEF8`/`#1F5E99`), onderaan RAM `69%`.

Open (340px):
- Kop 44px: tabs `Research` | `Whisper` (Whisper-tab toont badge met % of "klaar"), `»` inklappen.
- Geheugenregel: "Lokaal · RAM" + balk + `69%`; klik toont uitsplitsing Qwen en Whisper (bestaande waarden).
- Research (Qwen)
  - Contextchip = het geselecteerde bestand (of project / "Home"); verandert mee met selectie.
  - Snelknoppen: Samenvatten · Toetsvragen maken · Verwante notities.
  - Antwoorden met bronverwijzingen naar notities.
  - Invoer onderaan (textarea + verstuurknop).
- Whisper
  - `Opname starten` en `Audiobestand…`; keuze "Opslaan in" (project).
  - Wachtrij met per item: naam, voortgangsbalk + %, status ("Transcriberen · op de achtergrond"), Pauzeren; afgeronde items: "Klaar · opgeslagen als notitie in <project> · openen".
- Openen via: strook, ⌘J (Research), ⌘K-acties.

### Harde eis: Whisper blokkeert de UI niet
- Transcriptie draait in een achtergrondproces/worker/queue, los van de UI-thread en los van of de AI-balk open is.
- Geen modals, spinners over het scherm of disabled-states tijdens transcriptie; de gebruiker kan vrij navigeren, typen en Qwen gebruiken.
- Voortgang komt binnen via events/polling en wordt alleen getoond in de strook en de Whisper-tab.
- Bij gereed: niet-blokkerende melding (toast) + notitie aangemaakt in gekozen project.
- Gelijktijdig Qwen + Whisper: als RAM krap is, in de wachtrij zetten met status in plaats van blokkeren.

## 5. Home (middenvlak)

Container max 1240px, gecentreerd, padding 28/32px. Twee kolommen (wrap op smal scherm):

- Links — dagoverzicht: kop "Vrijdag 27 november" (datum van vandaag) + "4 open · niets te laat".
  - Groepen: Te laat (alleen tonen als er iets is, rood), Bezig, Komende dagen.
  - Rij 42px: checkbox · titel (ellipsis) · gekoppeld bestand als chip `↳ Cursus haydar dag 2` (klik = open bestand in project) · projectblokje + korte naam · datum/status rechts (Bezig in blauw `#2F6FB0`).
  - Taken uit `_templates` (voorbeeldtaken) niet tonen.
- Rechts — Ga verder (max 340px): laatst geopende bestanden, 38px-rijen: projectblokje · naam zonder `.md` · tijd.
- Streams blijven beschikbaar als opgeslagen filters onder Taken.

## 6. Project — Bestanden

- Werkbalk (40px): "Projectmap · 9 van 465 bestanden" (map + telling samen, zodat beide getallen duidelijk zijn) · filter Bron (Alle / reMarkable — reMarkable is geen aparte tab meer) · Sorteer (Gewijzigd / Naam). Zoeken in project = ⌘K met projectscope (geen apart zoekveld).
- Lijst + voorbeeld (master-detail):
  - Lijst links 320–380px: rijen 40px, naam zonder extensie, label "1 taak" als er een gekoppelde taak is, tijd rechts. Geselecteerd: `#ECE5DA`.
  - Voorbeeld rechts (`#FFFDF9`): pad "Minor SbD / Projectmap · gewijzigd 09:16", titel 28px, chip met gekoppelde taak + status, daarna de markdown-inhoud in een leeskolom van max. 760px.
  - Klik in lijst = voorbeeld wisselt (geen paginawissel); dubbelklik / Openen = editor.
- Overzicht, Taken en Links krijgen dezelfde opbouw (werkbalk + inhoud), zonder eigen paginakop.

## 7. Stijl

- Font: Inter 400/500/600. Basis 14px, labels 12–12.5px.
- Kleuren: achtergrond `#FAF8F4`, balken `#F1EDE6`, kaarten/panelen `#FFFDF9`, lijnen `#ECE7DF`/`#E4DED4`, tekst `#2B2622`, gedempt `#5E544B`/`#6F655C` (contrast ≥ 4.5:1 op achtergrond), accent `#5C3D22`, link `#6B4A2B`, "bezig" `#2F6FB0`.
- Status en datum zijn aparte dingen: status = bolletje/kleur links of label, datum = rechts gedempt. Rood alleen voor te laat.
- Alle knoppen echte `<button>`/`<a>`, icon-only met `aria-label`.

## 8. Wat verdwijnt

- Linker iconenbalk (SB/DS/SU-afkortingen, losse iconen, 69% zonder uitleg).
- Paginatitels "Home" / projectnaam als grote kop.
- Twee aparte zoekvelden (globaal + project).
- Oranje waarschuwing "63 niet gecontroleerd" in elke kop.
- Tab "reMarkable" (wordt bronfilter).
- `.md`-extensie in lijsten.

## 9. Acceptatiecriteria 0.30.0

- [ ] Geen linker zijbalk; bovenbalk ≤ 48px; middenvlak gebruikt volle breedte bij ingeklapte AI-balk.
- [ ] Projecttabs: inactief = kort, actief = volle naam + subweergaven; wisselen behoudt subweergave.
- [ ] ⌘K opent omnibox met projectscope; bestanden, taken, Qwen-vraag (Tab) en `>`-commando's werken.
- [ ] ⌘J / strook opent Research; contextchip volgt selectie.
- [ ] Whisper-transcriptie loopt door terwijl gebruiker navigeert en Qwen gebruikt; voortgang zichtbaar in ingeklapte strook; geen enkele blokkerende UI.
- [ ] RAM-% klikbaar met uitsplitsing Qwen/Whisper.
- [ ] Bovenbalk toont vrije schijfruimte met kleurdrempels; klik toont verbruik per onderdeel en opruimacties met bevestiging; Whisper en modeldownloads controleren vooraf de ruimte.
- [ ] Home: groepen Te laat/Bezig/Komende dagen, taak→bestand-chip, geen `_templates`-taken.
- [ ] Project Bestanden: master-detail met voorbeeld, "Projectmap · X van Y bestanden", bronfilter.
- [ ] Versienummer 0.30.0 + changelog-regel.

## 10. Changelog (concept)

```
## 0.30.0
- Nieuwe focus-layout: linker zijbalk vervangen door bovenbalk met inschuifbare projecttabs.
- ⌘K: één omnibox voor zoeken, Qwen-vragen en commando's (o.a. transcriberen).
- Lokale AI-balk rechts (Research/Qwen + Whisper), inklapbaar tot strook met voortgang.
- Whisper draait volledig op de achtergrond, zonder de interface te blokkeren.
- Vrije schijfruimte in de bovenbalk, met overzicht van wat NotesDive gebruikt en opruimacties.
- Home als dagoverzicht met taken gekoppeld aan bestanden.
- Projectbestanden met voorbeeldvenster; reMarkable als bronfilter.
```

## 11. Open punten (beslissen tijdens bouw)

- Waar staan niet-vastgezette en gearchiveerde projecten precies (alleen via `+`/⌘P, of ook een menu)?
- Moet de AI-balk per project onthouden of hij open/dicht stond?
- Bestaande implementatie van "63 niet gecontroleerd" (bronstatus): welke lijst opent de badge?
- Smalle vensters (< 1100px): AI-balk open dan als overlay in plaats van duwen?
