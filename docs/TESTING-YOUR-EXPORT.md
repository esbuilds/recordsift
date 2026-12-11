# Testing Recordsift with your own tree

Thank you for helping. Recordsift has only been tested with invented files written to match each program's documentation, so a real export from your program is the most useful thing it can get right now. This takes about 20 minutes.

You will need a family tree in a genealogy program or website, and a computer with a current web browser. Nothing to install.

## Your tree stays on your computer

Recordsift runs inside your browser tab. The file you choose is read there and is never uploaded: there is no server to send it to. When you close the tab it is gone, unless you click "Keep in this browser".

Please **do not send us your file**, and do not send names, dates or notes of anyone who may still be living. Everything we ask for below is counts and short descriptions.

## 1. Export your tree as a GEDCOM file

GEDCOM is the standard file every genealogy program can write. Menus change between versions, so if yours look different, search your program's help for "export GEDCOM".

- **Ancestry.** Open the tree, then Tree Settings. Under "Manage your tree", choose Export tree. When the file is ready, click Download your GEDCOM file. Only the tree's owner can export it.
- **FamilySearch.** While signed in, go to familysearch.org/innovate/export. FamilySearch says this saves 8 generations of your ancestors, starting from you, as a GEDCOM 7 file, without photos. We have not been able to check this page ourselves, so tell us what you saw. If it does not work for you, RootsMagic, Legacy and Ancestral Quest can download a branch from FamilySearch and export it.
- **MyHeritage.** Family tree menu, Manage trees, then Export to GEDCOM next to your tree. MyHeritage emails you a download link.
- **RootsMagic.** File > Export (in newer versions, the Files page, then Export data), choose GEDCOM, keep "Entire database", and save.
- **Family Tree Maker.** File > Export, choose Entire file, GEDCOM as the format, and save.
- **Legacy Family Tree.** File > Export to > GEDCOM File. Set "Produce file for" to GEDCOM 5.5 (Standard), then Select File Name and START EXPORT.
- **Gramps.** Family Trees > Export, choose GEDCOM, and follow the steps.
- **Anything else.** Look for Export or Save as GEDCOM in the File menu.

If you are offered a choice, leave media out. Recordsift does not use photos. Note where the file was saved.

## 2. Open it in Recordsift

1. Go to **https://esbuilds.github.io/recordsift/app/**
2. Click **Import a GEDCOM file** and choose your file (`.ged` or `.zip`).
3. You will see **Review before importing**. Before clicking Import, write down:
   - the number of people and families it shows
   - the "Problems found while reading" line (errors, warnings, notes)
   - how many kinds of line are listed under "Kept as written, not used in the views"
4. Click **Import**. You land on the tree checkup.

## 3. What to check

Keep your genealogy program open next to Recordsift and compare.

1. **Counts.** Do the people and families roughly match what your program says?
2. **Three people you know well.** Search for each one. Are their names, dates, places, parents, partners and children right? Is anything missing?
3. **Three facts you know have a source.** Open each person and look at the fact. Does Recordsift show the citation? A fact only counts as cited when the citation is attached to that fact, not just to the person.
4. **The checkup numbers.** Does "cite a source" look about right for your tree, or far off?
5. **Two or three items under "Things to check".** For each, look it up in your program. Was it a real problem, a false alarm, or worded in a way you could not follow?
6. **"What this file did not carry, or we could not read".** Do any dates appear there that look normal to you?
7. **Speed.** Did anything take longer than about ten seconds?

## 4. Tell us how it went

Describe what you saw in your own words rather than pasting from the screen. If you do want to paste a warning or a finding, set **Privacy** in the top bar to **Mask everyone** before you choose your file. Names, places, exact dates, notes and source text are then masked, and quoted text in the import warnings is hidden.

Then either:

- fill in the **"How did my export go?"** form at https://github.com/esbuilds/recordsift/issues/new/choose (needs a free GitHub account), or
- send the same answers to the person who invited you to test.

The form asks: which program and version you exported from, how you exported, roughly how many people, what looked right, what looked wrong or confusing, and which computer and browser you used.

Short answers are fine. "Counts matched, two of my baptisms showed no source but they have one in RootsMagic" is exactly the kind of report that helps.

## 5. Clean up

Close the tab and the tree is gone. If you clicked "Keep in this browser", click **Delete saved copy** first. The GEDCOM file you exported is still on your computer; delete it too if you do not need it.
