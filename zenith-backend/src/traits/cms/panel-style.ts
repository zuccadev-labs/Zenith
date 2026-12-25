/** Styles of the editing panel (panel.ts). System fonts only: the page loads nothing from outside. */
export const PANEL_STYLE = String.raw`
:root {
  color-scheme: light dark;
  --ground: light-dark(#e9eeec, #10181a);
  --sheet: light-dark(#ffffff, #182325);
  --ink: light-dark(#16252a, #e3ecea);
  --soft: light-dark(#51646a, #9fb3b3);
  --line: light-dark(#c9d4d2, #2f4043);
  --edge: light-dark(#6f8285, #758b8d);
  --live: light-dark(#0b6b57, #5fd0b1);
  --on-live: light-dark(#ffffff, #06231c);
  --wait: light-dark(#8f5200, #f0b45e);
  --wrong: light-dark(#b0281e, #ff9d90);
  --wash: light-dark(#dcebe7, #1f3a37);
  font-family: Seravek, "Gill Sans Nova", Ubuntu, Calibri, "DejaVu Sans", source-sans-pro, sans-serif;
  line-height: 1.5;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--ground); color: var(--ink); min-height: 100dvh; }
#app { min-height: 100dvh; display: flex; flex-direction: column; }
h1, h2, h3, p { margin: 0; }
h1 { font-size: 1.6rem; line-height: 1.2; font-weight: 600; text-wrap: balance; overflow-wrap: anywhere; }
h2 { font-size: 1.15rem; font-weight: 600; }
[hidden] { display: none !important; }
.hidden-text { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; white-space: nowrap; }
.soft { color: var(--soft); }
.small { font-size: .9rem; }
a { color: var(--live); }
:focus-visible { outline: 3px solid var(--live); outline-offset: 2px; }

button, .button { font: inherit; min-height: 2.75rem; padding: .4rem 1rem; border-radius: 6px; border: 1px solid var(--edge); background: transparent; color: var(--ink); cursor: pointer; }
button:hover { background: var(--wash); }
button.main { background: var(--live); border-color: var(--live); color: var(--on-live); font-weight: 600; }
button.main:hover { filter: brightness(1.08); }
button.wrong { color: var(--wrong); border-color: var(--wrong); }
button.plain { border-color: transparent; padding-inline: .6rem; }
button:disabled { opacity: .55; cursor: default; }
input, select, textarea { font: inherit; font-size: max(1rem, 1em); color: inherit; background: var(--sheet); border: 1px solid var(--edge); border-radius: 6px; padding: .55rem .7rem; min-height: 2.75rem; width: 100%; }
textarea { resize: vertical; min-height: 7rem; line-height: 1.5; }
textarea.code { font-family: ui-monospace, "Cascadia Code", Menlo, Consolas, monospace; font-size: .95rem; }
input[type=checkbox] { width: 1.25rem; height: 1.25rem; min-height: 0; flex: none; accent-color: var(--live); }
.bad-value { border-color: var(--wrong); }
.trouble { color: var(--wrong); }

.enter { margin: auto; width: min(24rem, 100% - 2rem); padding: 2rem 0; display: grid; gap: 1.25rem; }
.enter form { display: grid; gap: 1.1rem; }

.top { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1rem; padding: .6rem 1.25rem; border-bottom: 1px solid var(--line); }
.top strong { font-weight: 600; margin-inline-end: auto; }
.top select { width: auto; max-width: 14rem; }
.top label { display: flex; align-items: center; gap: .5rem; }

.desk { flex: 1; display: grid; grid-template-columns: minmax(18rem, 23rem) minmax(0, 1fr); }
.shelf { border-inline-end: 1px solid var(--line); padding: 1.1rem 1.25rem; display: flex; flex-direction: column; gap: 1rem; }
.shelf .tools { display: grid; gap: .7rem; }
.field { display: grid; gap: .3rem; min-width: 0; }
.field > button { justify-self: start; }
.field > label, .field > .bar > label, legend { font-weight: 600; padding: 0; }
.rows { list-style: none; margin: 0 -.6rem; padding: 0; }
.rows a { display: grid; grid-template-columns: .5rem 1fr; gap: 0 .75rem; padding: .6rem; border-radius: 6px; color: inherit; text-decoration: none; }
.rows a:hover { background: var(--wash); }
.rows a[aria-current] { background: var(--wash); }
.rows .name { font-weight: 600; overflow-wrap: anywhere; }
.rows .small { grid-column: 2; }

/* What readers have of an entry: nothing (hollow), all of it (full) or an older version (half). */
.mark { grid-row: 1 / span 2; width: .5rem; border-radius: 3px; border: 2px solid var(--edge); }
.mark.published { background: var(--live); border-color: var(--live); }
.mark.modified { border-color: var(--wait); background: linear-gradient(to top, var(--wait) 50%, transparent 50%); }

.page { padding: 1.5rem clamp(1rem, 4vw, 3rem) 4rem; min-width: 0; }
.page > * { max-width: 46rem; }
.alone { width: min(50rem, 100%); margin-inline: auto; display: grid; gap: 1.5rem; align-content: start; }
.stack { display: grid; gap: 1.1rem; }
.card { display: grid; gap: 1rem; padding: 1rem 1.1rem 1.2rem; border: 1px solid var(--line); border-radius: 8px; background: var(--sheet); }
.card h3 { font-size: 1.05rem; font-weight: 600; margin-inline-end: auto; overflow-wrap: anywhere; min-width: 0; }
.card .bar { column-gap: 1.2rem; }
.card > .bar:first-child { column-gap: .25rem; }
.pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(15rem, 100%), 1fr)); gap: 1rem; align-items: end; }
.empty { display: grid; gap: .75rem; justify-items: start; padding-top: 2rem; }
.head { display: grid; gap: .75rem; }
.state { display: grid; grid-template-columns: .5rem 1fr; gap: 0 .75rem; }
.bar { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
.actions { position: sticky; top: 0; z-index: 2; background: var(--ground); padding: .75rem 0; border-bottom: 1px solid var(--line); margin-bottom: 1.5rem; }
.fields { display: grid; gap: 1.6rem; }
.tag { font-weight: 400; color: var(--soft); font-size: .9rem; }
fieldset { border: 0; margin: 0; padding: 0; display: grid; gap: .4rem; min-width: 0; }
.check { display: flex; align-items: center; gap: .6rem; min-height: 2.25rem; }
.tongues { display: flex; flex-wrap: wrap; gap: .25rem; border: 0; padding: 0; }
.tongues button[aria-pressed=true] { background: var(--wash); border-color: var(--live); font-weight: 600; }

.rich { border: 1px solid var(--edge); border-radius: 6px; background: var(--sheet); }
.rich .bar { gap: .15rem; padding: .25rem; border-bottom: 1px solid var(--line); }
.rich .bar button { min-width: 2.5rem; min-height: 2.5rem; padding: .2rem .6rem; border-color: transparent; }
.rich .bar button[aria-pressed=true] { background: var(--wash); }
.paper { padding: .9rem 1rem; min-height: 12rem; line-height: 1.6; overflow-wrap: anywhere; }
.paper > * { margin: 0 0 .8rem; }
.paper h2 { font-size: 1.35rem; }
.paper h3 { font-size: 1.12rem; font-weight: 600; }
.paper blockquote { border-inline-start: 3px solid var(--live); padding-inline-start: 1rem; margin-inline: 0; }
.paper li > p { margin: 0; }
.picture { max-width: min(18rem, 100%); max-height: 12rem; border-radius: 4px; border: 1px solid var(--line); }
.chips { list-style: none; margin: 0; padding: 0; display: grid; gap: .35rem; }
.chips li { display: flex; align-items: center; gap: .5rem; justify-content: space-between; border: 1px solid var(--line); background: var(--sheet); border-radius: 6px; padding-inline-start: .8rem; overflow-wrap: anywhere; }

dialog { border: 1px solid var(--edge); border-radius: 10px; background: light-dark(#ffffff, #182325); color: var(--ink); padding: 1.4rem; width: min(34rem, 100% - 2rem); max-height: calc(100dvh - 2rem); overflow: auto; }
dialog::backdrop { background: rgb(8 20 22 / .5); }
dialog form, dialog .stack { display: grid; gap: 1.1rem; }
dialog .bar { justify-content: flex-end; }
dialog .bar .wrong:first-child { margin-inline-end: auto; }
.history { list-style: none; margin: 0; padding: 0; }
.history li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: .5rem; padding: .5rem 0; border-top: 1px solid var(--line); }
.notice { position: fixed; inset: auto 1rem 1rem auto; max-width: min(28rem, 100% - 2rem); padding: .75rem 1rem; border-radius: 8px; background: var(--ink); color: var(--ground); z-index: 5; }
.back { display: none; }

@media (max-width: 52rem) {
  .desk { grid-template-columns: minmax(0, 1fr); }
  .shelf { border: 0; }
  .desk.open .shelf, .desk:not(.open) .page { display: none; }
  .back { display: inline-block; justify-self: start; }
  .top { padding-inline: 1rem; }
  .shelf { padding-inline: 1rem; }
}
@media (forced-colors: active) { .mark.published { background: CanvasText; } }
`;
