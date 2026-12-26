# Using Recordsift with Claude Desktop

The Recordsift extension lets Claude read a family tree file on your computer, so you can ask questions about it in plain language. It only reads. It cannot change your tree, open other files or reach the internet.

You do not need to install the Recordsift app, and you do not need a terminal.

Checked on 10 December 2026 with Claude Desktop 6.28899.6 on macOS. Windows has not been tested. Menu names can change between Claude Desktop versions.

## Before you start: what leaves your computer

Your tree file stays where it is. The extension reads it and keeps a working copy in memory.

Claude itself runs on Anthropic's servers. When Claude looks something up in your tree, what it found is sent to Anthropic as part of your conversation, the same way the messages you type are. That can include names, dates, places, notes, source text and the original GEDCOM lines for the people you asked about, and the name of the file.

People who may still be living are left out unless you choose otherwise. See "Living people" below for the rule and its one gap.

If you want nothing at all to leave your computer, do not use this extension. Use Recordsift in the browser instead, or connect a model that runs on your own machine ([LOCAL-AI.md](LOCAL-AI.md), which needs a terminal).

## What you need

- The Claude Desktop app.
- Your family tree as a GEDCOM file: a `.ged` file, or the `.zip` that Ancestry and some other sites give you when you export a tree. Most genealogy programs and sites have an "Export tree" or "Export GEDCOM" option. The file can be up to 50 MB.
- The extension file, `recordsift.mcpb`: https://github.com/esbuilds/recordsift/releases/latest/download/recordsift.mcpb

## Install

1. Download `recordsift.mcpb` from the link above and remember where it was saved.
2. In Claude Desktop, open **Settings**, then **Extensions**. (In some versions this is under Settings, Desktop app, then "Manage" next to Extensions.)
3. Click **Advanced settings**, then **Install Extension**.
4. Pick the `recordsift.mcpb` file you downloaded.
5. Claude Desktop warns you that the extension is unsigned. See the next section for what that means. Continue if you are content with it.
6. A **Configure** window opens with two settings:
   - **Family tree file**: click **Browse** and pick your `.ged` or `.zip` file, or paste its path into the box.
   - **Include possibly-living people**: leave this off unless you have read "Living people" below.
7. Click **Save**.
8. On the extension's page, turn the switch to **Enabled**. The extension does nothing until you do this.

Then start a new chat and ask a question about your tree.

## What the unsigned warning means

A signed extension carries proof of who published it. This one does not, so Claude Desktop cannot confirm where the file came from, and it tells you so. The warning is about the missing proof. It is not a finding that something is wrong with the file.

What you can do about it:

- Download the file only from the Recordsift releases page on GitHub, using the link in this guide.
- If you would rather not trust a download, the whole source is in the repository and the extension can be built from it. See `packaging/mcpb/README.md`.

## Picking the file

- Pick the tree file itself (`.ged`), or the `.zip` export without unpacking it. If a zip holds photos and documents as well, only the GEDCOM inside is read.
- If you also use the Recordsift app on this computer, you can pick its `recordsift.db` instead. The app shows where that file is under Import, "Where your data lives".
- The file is read when the extension starts. If you export a newer copy of your tree later, point the setting at the new file, or replace the old one and then switch the extension off and on again.
- If the file cannot be read as a family tree, Claude will tell you it "could not read" the file and ask you to choose a `.ged` or `.zip` export. Open the extension's settings and pick a different file.

## Questions to try

- Which facts have no source?
- Who are the possible matches for Mary Sullivan born around 1880?
- Show me the evidence for this person's birth date.
- How are these two people connected?
- Which ancestors in this branch are missing citations?
- Are there any dates in my tree that cannot be right?

Claude may ask your permission the first time it uses one of the extension's tools.

Some things to keep in mind when reading the answers:

- Recordsift works out the counts, dates, relationships and checks from what your file records. Claude writes the sentences around them and can still get a detail wrong. Ask it for the evidence when something matters.
- A clean answer does not mean the tree is correct. The checks are a small fixed set of rules.
- When people are left out as possibly living, the answer should say how many were withheld. They are in your tree; they were only kept back from Claude.

## Living people

By default the extension withholds anyone who may still be living. The rule: no death, burial or cremation is recorded for them, and their latest possible birth is less than 110 years ago. Someone with no birth date and no death recorded counts as possibly living, unless they took part in a dated event that shows they were born at least 110 years ago, such as a marriage in 1850. That only applies when every date on their record, and every recorded birth of a parent, partner or child, is that old too. A recent, open-ended or unreadable date keeps them withheld.

Two consequences:

- An ancestor from long ago with no dates at all is also withheld, because the file gives no evidence either way. Recording a birth date or a death for them in your genealogy program, then exporting again, fixes that.
- Notes, obituaries and transcripts attached to people who have died are sent exactly as written. If an obituary names living relatives, those names are sent. This is the one gap in the rule.

Turning on **Include possibly-living people** sends their names, dates and places to Anthropic whenever Claude looks them up. Turn it on only if you are content with that.

## Turning it off, changing the file, or removing it

- **Turn it off:** open Settings, Extensions, open the Recordsift extension's page and switch **Enabled** off. Claude can no longer read the file. Nothing else on your computer changes.
- **Change the file or the living-people setting:** open the same page and open its settings.
- **Remove it:** the same page has an option to uninstall the extension. The exact wording of that option was not recorded when this guide was checked. Removing the extension does not touch your tree file.

The extension keeps no copy of your tree on disk, so there is nothing else to clean up on your computer. Conversations you have already had with Claude are kept or deleted under your Claude account's own settings, like any other chat.

## If something does not work

- **Claude does not seem to know about your tree.** Check that the extension is switched to Enabled, then start a new chat. If that does not help, restart Claude Desktop.
- **Claude says it could not read the file.** Check that the Family tree file setting points at a `.ged` or `.zip` export and that the file has not been moved or renamed.
- **A message about Node.js 22.13.** The extension needs a recent version of Node.js to run. On the Mac where this was tested, Claude Desktop used its own built-in copy (24.23.0) and nothing had to be installed. If you see this message, update Claude Desktop first.
- **Windows.** The extension has no Windows-specific parts and is expected to work, but nobody has tried it yet. If you do, a report either way is welcome at https://github.com/esbuilds/recordsift/issues. Leave names and dates from your tree out of the report.

## What was checked for this guide

On 10 December 2026 the unsigned extension was installed in Claude Desktop 6.28899.6 on macOS by the steps above, pointed at the synthetic demo family (`fixtures/demo.ged`), and enabled. Claude Desktop ran it on its built-in Node.js 24.23.0 and connected its eight tools. Asked "Which facts have no source?", Claude answered with the correct figures for that file: 34 facts with no source across 22 people, and 5 more findings withheld because they involve a possibly-living person.

Not checked: Windows, Linux, older Claude Desktop versions, the uninstall step, and whether switching the extension off and on is enough to pick up a replaced file (restarting Claude Desktop is the fallback).
