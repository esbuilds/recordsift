# Compatibility: what Recordsift reads from each program's GEDCOM

Status on 9 December 2026: verified with synthetic files modelled on the spec, not real exports.

Since 11 December 2026 there is also one real export, from Gramps, described under [Real exports](#real-exports).

Every row below is backed by a file in `fixtures/compat/` and assertions in `tests/compat.test.ts`. Those files were written by hand from public documentation of each program's GEDCOM structure and vendor tags (listed under Sources). Every person in them is invented. No file exported by Ancestry, FamilySearch, RootsMagic, MyHeritage, Gramps, Family Tree Maker or Legacy was used, so this page says what Recordsift does with the documented structure. A real export can contain things the public documentation does not mention. If yours does, the import preview lists it under "Kept as written, not used in the views", and nothing is dropped.

## The three outcomes

- **Read**: interpreted and used by the views, search and research checks.
- **Kept**: stored exactly as written, shown in the person's "original record" and counted in the import preview under "Kept as written, not used in the views". It drives no view and is not searchable.
- **Not supported**: something a user might expect that Recordsift does not do with this data.

Nothing is discarded on import. A tag Recordsift has never heard of is kept.

## Per source

| Source | Fixture | Read | Kept, not interpreted | Not supported |
| --- | --- | --- | --- | --- |
| Ancestry (member tree export, GEDCOM 5.5.1) | `fixtures/compat/ancestry.ged` | People, names with GIVN/SURN, sex, families, birth/residence/death/marriage events, lower-case qualifiers (`abt`, `aft`) and mixed-case months, places, source records with title, author and repository, citations with PAGE | `_APID` on citations and sources (Ancestry record id), `_MTTAG` pointers and `_MTTAG` records (MyTreeTags), `_ORIG`, `_DEST`, `HEAD.SOUR._TREE`, `OBJE` records and links, `SUBM`, `REPO` extras | Tag names are not joined to people. Media is not shown. `_APID` is not turned into a link. With no `PEDI` in the file, parent links are "unspecified", never assumed to be birth links |
| FamilySearch tree via RootsMagic (GEDCOM 5.5.1) | `fixtures/compat/rootsmagic-familysearch.ged` | `BEF`, `CAL`, `ABT`, `BET … AND …` dates, christening and burial, `QUAY`, `FAMC.PEDI adopted`, citations and sources | `_FSFTID` (FamilySearch person id), `_UID`, `_WEBTAG` (NAME, URL), source templates `_TMPLT` (FIELD, NAME, VALUE), `_SUBQ`, `_BIBL`, LDS ordinances `BAPL` and `SLGC` | FamilySearch ids are not used to match or link people. Template fields are not used to format citations. Ordinances are not timeline events |
| MyHeritage / Family Tree Builder (GEDCOM 5.5.1) | `fixtures/compat/myheritage.ged` | UTF-8 names and places, `EVEN` with `TYPE`, `FROM … TO …`, `EST`, `CAUS`, `AGE`, `DEAT Y` (a death with no date), citation PAGE, QUAY and `DATA.TEXT` | `_UPD`, record and per-fact `RIN` and `_UID`, `NAME._AKA`, inline `OBJE` with `_FILESIZE`, `_PHOTO_RIN`, `_DATE`, `_PLACE`, `PERSONALPHOTO`, `_ALBUM` records, citation `DATA.DATE` and `EVEN`/`ROLE`, header ids (`_PROJECT_GUID`, `_EXPORTED_FROM_SITE_ID`) | `_AKA` is not an alternate name, so search does not find it. Photos and albums are not shown |
| Gramps (GEDCOM 5.5.1) | `fixtures/compat/gramps.ged` | Name pieces, a second `NAME` with `TYPE aka` as an alternate name, event `TYPE`, `MAP`/`LATI`/`LONG` coordinates, `INT` dates with their phrase, `@#DJULIAN@` and `@#DFRENCH R@` dates, `FACT` with `TYPE`, `FAMC.PEDI`, `_FREL`/`_MREL` under `FAM.CHIL` as a separate link type per parent, repository name | `NAME._RUFNAME`, `NICK`, `_UID`, `CHAN` (change date and time), `SOUR.ABBR`, citation `DATA.DATE` | Call names and nicknames are not searchable. Change dates are not shown |
| Family Tree Maker (GEDCOM 5.5.1) | `fixtures/compat/ftm.ged` | `_FREL`/`_MREL` under `FAM.CHIL` (Natural, Step, Adopted), including a child listed in two families with different link types, `Abt.` with a full stop, `Unknown` typed in a date field read as an unknown date | `_MILT`, `_DEG`, `_ELEC`, `_EMPLOY`, `_DCAUSE`, `_MDCL` (with their DATE and PLAC), `_PHOTO`, `NAME._AKA`, `NAME._MARNM`, `FAM._SEPR`, `_MSTAT`, `_MEND`, citation `_APID` and `_LINK` | FTM's custom facts have dates and places in the file but do not appear on the timeline or map. Married names in `_MARNM` are not searchable. Separation is not a family event |
| Legacy Family Tree (GEDCOM 5.5.1, `CHAR ANSI`) | `fixtures/compat/legacy.ged` | Windows-1252 text, `_FREL`/`_MREL` (Biological, Foster), `SEX U`, `FROM … TO …`, an impossible date (`30 FEB 1941`) kept as written and flagged rather than guessed | `_TODO` with `_CAT`, `_LOCL`, `_RDATE`, `_CDATE`; `_PRIV`; `_TAG`; `_UID`; `_FSFTID`; `_FGRAVE`; `_VERI`; `ADDR` with `_NAME`, `_EMAIL`, `_SORT`, `_LIST1`; `CHIL._STAT` (Twin); `MARR._STAT`; `_NONE`; `SOUR._ITALIC`, `_PAREN`, `MEDI`; `OBJE` with `_PRIM`, `_SCBK`, `_TYPE`, `_DATE`; `_EVENT_DEFN` and `_PLAC_DEFN` records | `_PRIV` does not hide anything: use Recordsift's own privacy mode. `_NONE` ("no children") is not reported as a stated fact. To-do items are not listed. Twin status is not shown |
| GEDCOM 7.0 | `fixtures/compat/gedcom7.ged` | UTF-8 without a `CHAR` line, several `NAME`s with `TYPE`, `@VOID@` pointers as "explicitly unknown" (no placeholder person is created), `DATE.PHRASE`, `AGE`, `FRENCH_R` dates, `FAMC.PEDI`, `SNOTE` pointers resolved to the note text, `MAP` coordinates, citation PAGE, QUAY and `DATA.TEXT` | `UID`, `EXID` with `TYPE`, documented extension tags (`_FSFTID`), `NAME.TRAN`, `DATE.TIME`, `SDATE`, `PLAC.LANG`, `PLAC.TRAN`, `PLAC.EXID`, citation `EVEN`/`ROLE`, `NO` (stated non-events), `ASSO`, `FAMC.STAT`, `CREA`, `HUSB.PHRASE`, `OBJE` records | Translations and transliterations are not searchable. A stated non-event (`NO NATU`) is not shown as a fact. Associations are not drawn. `HEAD.SCHMA` is not used to resolve extension tags |

## Real exports

These files were written by the program itself. Every person in them is invented: each is Recordsift's demo family (`fixtures/demo.ged`) imported into the program and exported again. Assertions are in `tests/real-exports.test.ts`.

| Program | Fixture | How it was made | What it showed |
| --- | --- | --- | --- |
| Gramps 6.0.8 (macOS) | `fixtures/real/gramps-6.ged` | The demo with whole-person citations added to two people, imported with `Gramps -i demo-plus.ged -e gramps-6.ged`. Two lines were edited afterwards: `HEAD.FILE` and the media `FILE` path, which Gramps had written as absolute paths on the machine that made the file. | People, families and sources match the demo, with no warnings. Gramps keeps citations on the person record itself (level 1), which Recordsift now counts separately from fact citations. Of Mary Sullivan's two birth records only the 1879 baptism came back, so the second birth, its census citation and the conflict between them were lost in the round trip. Gramps imported both births (its own XML export still has them); its GEDCOM exporter writes only the birth and death marked as the person's main ones and skips every other birth or death event. This is a known Gramps issue, bug 0012966, "GEDCOM export doesn't include all birth or death events" (https://gramps.discourse.group/t/gedcom-export-excludes-all-non-primary-events/6954). |

Gramps's own sample tree (2,157 invented people, shipped with Gramps) was also run through Recordsift without being added to the repository, because it is GPL-licensed. People (2,157), families (762) and sources (4) matched Gramps's own counts, with no warnings. 2,827 of its 2,839 citations are on whole person or family records.

## Things that hold for every source

- **Dates.** Uncertain dates stay uncertain (`ABT`, `BEF`, `BET`, `FROM`/`TO`, `INT`). A date that cannot be read is kept as written and listed in the import warnings. Nothing is rounded to a precise day.
- **Relationships.** Only links stated in the file are used. A missing `PEDI` gives "unspecified".
- **Citations.** `SOUR` pointers with `PAGE`, `QUAY` and `DATA.TEXT` are read; inline free-text citations are read too. Vendor additions under a citation are kept.
- **Media.** Media records and file links are kept as written. Recordsift does not copy, open or show media files.
- **Encodings.** UTF-8, UTF-16, ANSEL and ANSI (Windows-1252) are read. See `tests/ansel.test.ts` and `tests/gedcom.test.ts`.

## Zip files

Ancestry can deliver a tree as a `.zip` that holds the `.ged` plus media, and GEDCOM 7 defines GEDZIP (`gedcom.ged` at the root of a zip). Recordsift reads the GEDCOM file out of either. The other files are counted in the import preview and never opened, imported or stored. Limits: one GEDCOM per archive unless a root `gedcom.ged` exists, no password-protected or zip64 archives, the usual import size limit on the GEDCOM inside, and a refusal when the archive claims an implausible compression ratio. Tested with archives generated in `tests/compat-gedzip.test.ts`, not with a real Ancestry download.

## What has not been checked

- No real export from Ancestry, FamilySearch, RootsMagic, MyHeritage, Family Tree Maker or Legacy, and from Gramps only the round trip above. Header strings such as product names and version numbers in the fixtures are illustrative.
- RootsMagic's sort date (`_SDATE`) and colour (`_COLOR`) tags are left out of the fixture: the RootsMagic support page that names them refuses automated fetching, so their placement could not be read. They would be kept like any other tag.
- Whether Legacy writes `_EVENT_DEFN` and `_PLAC_DEFN` at level 0 or under `HEAD`. The fixture uses level 0; either way they are kept.
- Ancestry's zip layout. The zip reader accepts any zip with exactly one `.ged`, wherever it sits.
- Programs not listed here (Family Historian, Reunion, webtrees, Heredis, Ahnenblatt and others). Standard GEDCOM 5.5.1 from them should import; their vendor tags will be kept.

If you have an export that imports badly, the most useful report is the list under "Kept as written, not used in the views" (tag names and counts only) and the warnings from the import preview. Warnings can quote text from the file, so set Privacy to "Mask everyone" before choosing the file, which hides quoted text in them. [TESTING-YOUR-EXPORT.md](TESTING-YOUR-EXPORT.md) walks a tester through the whole check.

## Sources

Specifications:

- GEDCOM 5.5.1: https://gedcom.io/specifications/ged551.pdf
- FamilySearch GEDCOM 7.0, including GEDZIP: https://gedcom.io/specifications/FamilySearchGEDCOMv7.html

Vendor structure and tags:

- webtrees custom tag registry, one file per program (Ancestry, FamilySearch, FamilyTreeBuilder, FamilyTreeMaker, Legacy, MyHeritage, RootsMagic), which records where each vendor tag sits: https://github.com/fisharebest/webtrees/tree/main/app/CustomTags
- Legacy Family Tree's own list of its custom tags: https://legacyfamilytree.com/help/en/articles/12810043-gedcom-files-custom-tags-in-legacy
- Legacy on `_FSFTID`, `_FGRAVE` and `_BGRAVE`: https://legacyfamilytree.com/blog/2020/06/tuesdays-tip-exporting-a-gedcom-advanced/
- Gramps GEDCOM exporter source: https://github.com/gramps-project/gramps/blob/master/gramps/plugins/export/exportgedcom.py
- Ancestry header and `_MTTAG` structure, from a sample with invented people posted on the Gramps forum: https://gramps.discourse.group/t/importing-tags-from-ancestry/6429
- Ancestry `_APID` value shape, from a RootsMagic community thread: https://community.rootsmagic.com/t/treeshare-and-ancestry-records/14018

Ancestry does not publish a description of its export format. Its rows rest on third-party descriptions and are the least certain on this page.
