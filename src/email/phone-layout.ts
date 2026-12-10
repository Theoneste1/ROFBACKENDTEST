/**
 * Phone layout of every HTML e-mail (owner 2026-12-10: "it was looking with large fontsize" on a phone).
 *
 *  - Mail apps (iPhone Mail, some Android apps) enlarge small-screen text on their own; `text-size-adjust: 100%` asks
 *    them not to. A reader's own larger-text setting is still honoured.
 *  - On screens up to 600 px wide, slightly smaller text and narrower margins. Inline styles keep the desktop sizes, so
 *    an app that ignores this <style> block shows the e-mail exactly as before.
 *
 * Layout only: no wording changes. The class names are set on the elements by src/email/templates.ts and
 * src/predefined-emails/predefined-email-format.ts.
 */

/** Class names used by the phone rules (one per kind of element). */
export const PHONE = {
  outer:  'rof-outer',   // the cell around the card: outer margin
  pad:    'rof-pad',     // card sections: side padding
  text:   'rof-text',    // paragraphs, lists, signature
  h1:     'rof-h1',
  h2:     'rof-h2',
  h3:     'rof-h3',
  cell:   'rof-cell',    // table cells and notes
  head:   'rof-head',    // table header cells
  small:  'rof-small',   // letterhead address, footer
  button: 'rof-button',
} as const;

/** Inline style for <body>: no automatic text enlargement. */
export const BODY_TEXT_ADJUST = '-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;text-size-adjust:100%;';

/** The <style> block for <head>. */
export const PHONE_STYLE = `<style>
body,table,td,p,a,li,div,span{-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;text-size-adjust:100%}
@media only screen and (max-width:600px){
.${PHONE.outer}{padding:12px 4px !important}
.${PHONE.pad}{padding-left:16px !important;padding-right:16px !important}
.${PHONE.text}{font-size:14px !important;line-height:1.55 !important}
.${PHONE.h1}{font-size:19px !important}
.${PHONE.h2}{font-size:16px !important}
.${PHONE.h3}{font-size:14px !important}
.${PHONE.cell}{font-size:13px !important;padding:7px 8px !important}
.${PHONE.head}{font-size:12px !important;padding:7px 8px !important}
.${PHONE.small}{font-size:11px !important}
.${PHONE.button}{font-size:15px !important;padding:12px 22px !important}
}
</style>`;
