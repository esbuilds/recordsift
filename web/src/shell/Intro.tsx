// First-run copy shared by the welcome screen, the demo and the import dialog: what Recordsift is, how to get
// a GEDCOM file out of a genealogy program, and the optional Claude Desktop extension.
import { CaretRight, FileArrowUp, X } from '@phosphor-icons/react';
import { MODE } from '../api.ts';

/** Fired on window to open the import dialog from outside App (the bar above the app, the demo introduction). */
export const OPEN_IMPORT = 'recordsift:open-import';
export const openImport = () => window.dispatchEvent(new Event(OPEN_IMPORT));

/** The release asset keeps this name, so the link always fetches the newest version. */
export const EXTENSION_URL = 'https://github.com/esbuilds/recordsift/releases/latest/download/recordsift.mcpb';

export const WHAT_IT_IS = 'Recordsift reads a family tree file (GEDCOM) and gives it a checkup: which facts cite a source, which records disagree and which dates cannot be right. Every fact links back to its source and to the lines of the file it came from.';
export const WHERE_IT_STAYS = MODE === 'server'
  ? 'Your file stays on this computer. Nothing is uploaded and there is no account.'
  : 'Your file never leaves this device. It is read in this browser tab, nothing is uploaded and there is no account.';

/** How to get a .ged file. The Ancestry steps follow Ancestry's help page "Uploading and Downloading Trees". */
export function GedcomHelp() {
  return (
    <details className="help-fold">
      <summary><CaretRight className="disclosure" aria-hidden /> How do I get a GEDCOM file?</summary>
      <div className="help-body">
        <p>A GEDCOM file is the common format for moving a family tree between programs. Its name ends in .ged. Saving one makes a copy and does not change your tree.</p>
        <ul>
          <li><strong>Ancestry:</strong> open the Trees tab and pick your tree. Choose More (three dots), then Tree Settings, then Export tree. When it is ready, choose Download Your GEDCOM File. It arrives as a .zip, which you can use here as it is.</li>
          <li><strong>MyHeritage, RootsMagic, Family Tree Maker, Legacy, Gramps and most other programs:</strong> look for Export, usually in the File menu or the family tree menu, and choose GEDCOM.</li>
        </ul>
        <p>Menus move from time to time. If yours looks different, search the program's help for "export GEDCOM".</p>
      </div>
    </details>
  );
}

/** Optional extension for Claude Desktop. Says plainly what is sent to Anthropic. */
export function ClaudeNote() {
  return (
    <details className="help-fold">
      <summary><CaretRight className="disclosure" aria-hidden /> Optional: ask Claude about your tree</summary>
      <div className="help-body">
        <p>You do not need this to use Recordsift. If you use the Claude Desktop app, a separate Recordsift extension lets Claude read a GEDCOM file on your computer and answer questions about it, such as "Which facts have no source?" It can only read. It never changes the file.</p>
        <p><strong>What is sent:</strong> the answers the extension gives Claude go to Anthropic, the company that makes Claude, as part of your conversation. The file itself stays on your computer. People who may still be living are left out unless you turn that on. Notes attached to people who have died are sent as written, so a living relative named in an obituary would be included.</p>
        <p><a href={EXTENSION_URL} rel="noopener noreferrer">Download the extension (recordsift.mcpb)</a></p>
        <p>To install it, open Claude Desktop and go to Settings, Extensions, Advanced settings, Install Extension, then pick the downloaded file. Claude warns that the extension is unsigned. Choose your family tree file, save, then switch the extension to Enabled. This was checked on a Mac. It has not been tested on Windows yet.</p>
      </div>
    </details>
  );
}

/** Shown above the demo family: what this page is, and the way to a person's own file. */
export function DemoIntro({ onHide }: { onHide: () => void }) {
  return (
    <section className="intro" aria-labelledby="intro-title">
      <div className="intro-head">
        <h1 id="intro-title">Find the weak spots in a family tree file</h1>
        <button className="icon-btn" onClick={onHide} aria-label="Hide this introduction"><X aria-hidden /></button>
      </div>
      <p>{WHAT_IT_IS}</p>
      <p>This is an invented family, so look around freely. The checkup below is where a tree starts. Pick a person to see their family graph, timeline and map.</p>
      <div className="row">
        <button className="btn btn-primary" onClick={openImport}><FileArrowUp aria-hidden /> Check your own file</button>
        <span className="intro-stays">{WHERE_IT_STAYS}</span>
      </div>
      <GedcomHelp />
      <ClaudeNote />
    </section>
  );
}
