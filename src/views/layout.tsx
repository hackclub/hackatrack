import type { Child, FC } from "hono/jsx";
import type { Viewer } from "../auth/viewer.ts";

const FONTS = "https://assets.hackclub.com/fonts/Phantom_Sans_0.7";
const FLAG = "https://assets.hackclub.com/flag-standalone.svg";

/**
 * Hack Club's palette and Phantom Sans, in the manner of Hack Club program sites:
 * a pill-nav sidebar, large rounded panels, and the brand colours used as accents.
 * Filled reds are a step deeper than the brand red so white text on them passes 4.5:1.
 */
export const STYLES = `
@font-face{font-family:"Phantom Sans";src:url("${FONTS}/Regular.woff2") format("woff2");font-weight:400;font-style:normal;font-display:swap}
@font-face{font-family:"Phantom Sans";src:url("${FONTS}/Italic.woff2") format("woff2");font-weight:400;font-style:italic;font-display:swap}
@font-face{font-family:"Phantom Sans";src:url("${FONTS}/Bold.woff2") format("woff2");font-weight:700;font-style:normal;font-display:swap}
:root{
  --bg:#fff;--snow:#f9fafc;--panel:#fff;--ink:#1f2d3d;--text:#3c4858;--muted:#5f6f84;--line:#e0e6ed;
  --red:#ec3750;--red-fill:#d42a45;--red-ink:#c8263f;--red-soft:#fdecef;--on-fill:#fff;
  --orange:#ff8c37;--yellow:#f1c40f;--green:#33d6a6;--cyan:#5bc0de;--blue:#338eda;--purple:#a633d6;
  --green-soft:#d5f6ea;--green-ink:#0f6b52;--yellow-soft:#fff4cc;--yellow-ink:#7a5a00;
  --s1:#338eda;--s2:#ff8c37;--night:#1f2d3d;--night-2:#2c3b4e;
  color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{
  --bg:#17171d;--snow:#1e1e25;--panel:#252429;--ink:#f9fafc;--text:#d5dbe3;--muted:#a9b4c4;--line:#3a3a44;
  --red-fill:#ff6b7f;--red-ink:#ff6b7f;--red-soft:rgba(236,55,80,.18);--on-fill:#17171d;
  --green-soft:rgba(51,214,166,.18);--green-ink:#6fe6c3;--yellow-soft:rgba(241,196,15,.16);--yellow-ink:#f5d95a;
  --s1:#338ced;--s2:#e76624;--night:#121217;--night-2:#2a2a33}}
*{box-sizing:border-box}
html{scrollbar-color:var(--line) transparent}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 "Phantom Sans",system-ui,-apple-system,"Segoe UI",sans-serif;accent-color:var(--red-fill);caret-color:var(--red-fill)}
::selection{background:var(--red-soft);color:var(--ink)}
:focus-visible{outline:3px solid var(--blue);outline-offset:2px}
a{color:var(--red-ink);text-underline-offset:.18em}
h1,h2,h3{color:var(--ink);font-weight:700;letter-spacing:-.015em;text-wrap:balance}
h1{font-size:clamp(1.75rem,1.2rem + 2vw,2.75rem);line-height:1.1;margin:0;overflow-wrap:anywhere}
h2{font-size:1.2rem;line-height:1.25;margin:0 0 .875rem}
p{margin:.5rem 0}
.muted{color:var(--muted)}
svg.icon{width:1.4em;height:1.4em;flex:none;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}

.shell{display:grid;grid-template-columns:17.5rem minmax(0,1fr);min-height:100vh}
.side{position:sticky;top:0;height:100vh;display:flex;flex-direction:column;gap:.375rem;padding:1.25rem 1rem;overflow-y:auto}
.brand{display:flex;align-items:center;gap:.625rem;color:var(--ink);text-decoration:none;font-weight:700;font-size:1.6rem;letter-spacing:-.03em;padding:0 .5rem;margin-bottom:1rem}
.brand .mark{display:grid;place-items:center;width:2.25rem;height:2.25rem;border-radius:.7rem;background:linear-gradient(160deg,var(--orange),var(--red) 60%);color:#fff;font-size:.95rem}
.side nav{display:flex;flex-direction:column;gap:.25rem}
.side nav a{display:flex;align-items:center;gap:.875rem;padding:.75rem 1.125rem;border-radius:999px;color:var(--text);text-decoration:none;transition:background-color .15s}
.side nav a:hover{background:var(--snow)}
.side nav a[aria-current=page]{background:var(--red-soft);color:var(--red-ink);font-weight:700}
.byline{margin-top:auto;display:flex;align-items:center;gap:.875rem;padding:.875rem 1rem;border:1px solid var(--line);border-radius:1.25rem;color:var(--muted);font-size:.9rem;line-height:1.3;text-decoration:none}
.byline img{height:2.25rem;width:auto}
.byline b{display:block;color:var(--ink)}
.col{min-width:0;display:flex;flex-direction:column}
.topbar{display:flex;justify-content:flex-end;align-items:center;gap:1rem;padding:.875rem 2rem 0}
.topbar .who{display:flex;align-items:center;gap:.375rem;color:var(--muted);font-size:.95rem;min-width:0;overflow-wrap:anywhere}
.topbar.out{justify-content:space-between;padding:1.25rem 2rem 0}
.topbar.out .brand{margin:0;padding:0}
main{width:100%;max-width:76rem;margin:0 auto;padding:1.5rem 2rem 5rem}

button,.button{display:inline-flex;align-items:center;justify-content:center;gap:.5rem;padding:.625rem 1.25rem;border:1px solid transparent;border-radius:999px;background:var(--red-fill);color:var(--on-fill);font:inherit;font-weight:700;line-height:1.25;cursor:pointer;text-decoration:none;white-space:nowrap;transition:transform .2s cubic-bezier(.16,1,.3,1),box-shadow .2s cubic-bezier(.16,1,.3,1)}
button:hover,.button:hover{transform:scale(1.04);box-shadow:0 6px 16px -6px rgba(31,45,61,.35)}
button:active,.button:active{transform:scale(.98)}
.quiet{background:var(--snow);color:var(--ink);border-color:var(--line)}
.quiet.on{background:var(--red-soft);color:var(--red-ink);border-color:transparent}
.danger{background:transparent;color:var(--red-ink);border-color:currentColor}
.cta{width:100%;padding:.9rem 1.25rem;margin-bottom:.5rem}
button.link{background:var(--snow);color:var(--ink);border:0}
.hero .button.invert{background:#fff;color:#c8263f}
@media (prefers-reduced-motion:reduce){button,.button,.card{transition:none}button:hover,.button:hover,.card:hover{transform:none}}

.hero{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:2rem;background:var(--snow);border-radius:1.75rem;padding:2.25rem 2.5rem;margin-bottom:1.5rem;overflow:hidden}
.hero p.lede{font-size:1.2rem;color:var(--muted);margin:.625rem 0 0;max-width:40ch}
.hero .row{margin-top:1.25rem}
.hero .art{width:15rem;margin:-2.25rem -2.5rem -2.25rem 0;align-self:stretch;display:flex}
.hero .art svg{width:100%;height:auto}
.hero.red{background:#d42a45;color:#fff;padding:3.5rem 3.25rem}
.hero.red h1{color:inherit;font-size:clamp(2.25rem,1.2rem + 3.6vw,4.25rem);line-height:1.02;letter-spacing:-.035em}
.hero.red p.lede{color:inherit;font-size:1.35rem;max-width:30ch}
.hero.red .error{color:inherit;background:rgba(0,0,0,.2);display:inline-block;padding:.375rem .875rem;border-radius:999px;margin-top:1rem}
.polaroid{width:22rem;max-width:100%;background:#fff;color:#1f2d3d;border-radius:1.5rem;padding:.75rem .75rem 1rem;transform:rotate(3deg);box-shadow:0 18px 40px -12px rgba(31,45,61,.5);text-align:center;font-weight:700;font-size:1.05rem}
.polaroid svg{display:block;width:100%;height:auto;border-radius:1.1rem;margin-bottom:.75rem}

.panel{background:var(--panel);border:1px solid var(--line);border-radius:1.5rem;padding:1.5rem;margin-bottom:1.25rem;min-width:0}
.panel>:last-child{margin-bottom:0}
.grid{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fit,minmax(19rem,1fr));margin-bottom:1.25rem}
.grid>.panel{margin-bottom:0}
.head{display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;margin-bottom:.875rem}
.head h2{margin:0}
.row{display:flex;gap:.625rem;align-items:center;flex-wrap:wrap}

.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(9.5rem,1fr));gap:1.5rem 1rem;text-align:center}
.stat{display:flex;flex-direction:column;align-items:center}
.stat b{font-size:1.7rem;line-height:1.15;color:var(--ink);font-variant-numeric:tabular-nums;margin-top:.75rem}
.stat span:not(.disc){color:var(--muted);font-size:.9rem}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(11rem,1fr));gap:1.5rem 1rem;text-align:center}
.steps b{display:block;color:var(--ink);margin-top:.75rem;font-size:1.1rem}
.steps span:not(.disc){color:var(--muted);font-size:.95rem}
.disc{display:inline-grid;place-items:center;width:3.25rem;height:3.25rem;border-radius:50%;color:#1f2d3d;font-size:1.05rem}
.disc.lg{width:4rem;height:4rem;font-size:1.25rem}
.c-yellow{background:var(--yellow)}.c-orange{background:var(--orange)}.c-green{background:var(--green)}.c-cyan{background:var(--cyan)}
.c-red{background:var(--red);color:#fff}.c-blue{background:var(--blue);color:#fff}.c-purple{background:var(--purple);color:#fff}

.cards{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fill,minmax(17rem,1fr))}
.card{display:flex;flex-direction:column;background:var(--panel);border:1px solid var(--line);border-radius:1.5rem;overflow:hidden;color:inherit;text-decoration:none;transition:transform .25s cubic-bezier(.16,1,.3,1),box-shadow .25s cubic-bezier(.16,1,.3,1)}
.card:hover{transform:translateY(-3px);box-shadow:0 14px 28px -16px rgba(31,45,61,.4)}
.card .top{background:var(--night);padding:1.25rem;line-height:0}
.card .top svg{width:100%;height:auto}
.card .top text{font:700 30px "Phantom Sans",system-ui,sans-serif}
.card .body{padding:1.125rem 1.25rem;flex:1}
.card .body b{display:block;color:var(--ink);font-size:1.25rem;line-height:1.2;margin-top:.5rem;overflow-wrap:anywhere}
.card .foot{display:flex;justify-content:space-between;gap:.75rem;padding:.75rem 1.25rem;border-top:1px solid var(--line);color:var(--muted);font-size:.9rem}
.card.dashed{border:2px dashed var(--line);align-items:center;justify-content:center;gap:.5rem;min-height:14rem;color:var(--muted);font-weight:700;font-size:1.1rem}
.empty{border:2px dashed var(--line);border-radius:1.5rem;text-align:center;padding:3rem 1.5rem;color:var(--muted)}
.empty b{display:block;color:var(--ink);font-size:1.25rem;margin-bottom:.25rem}

.tag{display:inline-block;font-size:.8rem;font-weight:700;padding:.15rem .7rem;border-radius:999px;background:var(--snow);color:var(--muted);border:1px solid var(--line)}
.tag.shared{background:var(--green-soft);color:var(--green-ink);border-color:transparent}
.notice{display:flex;gap:.625rem;align-items:flex-start;background:var(--yellow-soft);color:var(--yellow-ink);padding:.75rem 1rem;border-radius:1rem;margin:.75rem 0;max-width:36rem}
.notice.ok{background:var(--green-soft);color:var(--green-ink)}
.error{color:var(--red-ink);font-weight:700}

table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:.5rem;border-bottom:1px solid var(--line);vertical-align:middle}
th{font-weight:700;color:var(--muted);font-size:.8rem}
td.num,th.num{text-align:right;white-space:nowrap}
tr:last-child td{border-bottom:0}
td.label{position:relative;max-width:0;width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink)}
td.label .bar{position:absolute;inset:5px auto 5px 0;background:var(--bar,var(--blue));opacity:.24;border-radius:999px;z-index:0}
td.label span{position:relative;z-index:1;padding-left:.375rem}
.t-red{--bar:var(--red)}.t-orange{--bar:var(--orange)}.t-yellow{--bar:var(--yellow)}.t-green{--bar:var(--green)}.t-cyan{--bar:var(--cyan)}.t-blue{--bar:var(--blue)}.t-purple{--bar:var(--purple)}
.t-yellow td.label .bar,.t-green td.label .bar,.t-cyan td.label .bar{opacity:.38}
.scroll{overflow-x:auto}
.tag{font-size:.78rem;font-weight:700;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:.2rem .6rem;white-space:nowrap}
table.cohort td,table.cohort th{text-align:center;white-space:nowrap;padding:.2rem;border-bottom:0}
table.cohort td:first-child,table.cohort th:first-child{text-align:left;padding-left:0}
table.cohort td span{display:block;padding:.3rem .5rem;border-radius:.6rem;color:var(--ink)}

label{display:block;font-weight:700;color:var(--ink);margin:1.125rem 0 .375rem}
label.check{display:flex;gap:.625rem;align-items:center}
label.check input{width:1.15rem;height:1.15rem}
input[type=text],input[type=date],textarea{width:100%;max-width:30rem;padding:.65rem 1rem;border:1px solid var(--line);border-radius:999px;background:var(--snow);color:var(--ink);font:inherit}
input[type=date]{width:auto;font-variant-numeric:tabular-nums}
input::placeholder,textarea::placeholder{color:var(--muted);opacity:1}
textarea{min-height:6rem;border-radius:1rem;font:.875rem/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
pre{background:var(--night);color:#e0e6ed;border-radius:1rem;padding:1rem 1.125rem;overflow-x:auto;font:.84rem/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;margin:.625rem 0}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em;background:var(--snow);border-radius:.4rem;padding:.1rem .35rem}

.big{font-size:1.75rem;margin:2.75rem 0 1rem}
.small{font-size:.85rem}
.steps p{margin:.25rem auto 0;max-width:26ch;color:var(--muted);font-size:.95rem}
.board{list-style:none;margin:0 0 .75rem;padding:0}
.board li{display:flex;align-items:center;gap:.75rem;padding:.4rem .75rem .4rem .4rem;border-radius:999px}
.board li.you{background:var(--red-soft)}
.board .who{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink)}
.board .anon{color:var(--muted);font-style:italic}
.board b{color:var(--ink);font-variant-numeric:tabular-nums}
.rank{display:grid;place-items:center;flex:none;width:2rem;height:2rem;border-radius:50%;background:var(--snow);color:var(--ink);font-weight:700;font-size:.9rem;font-variant-numeric:tabular-nums}
.rank.r1{background:var(--yellow);color:#1f2d3d}.rank.r2{background:var(--cyan);color:#1f2d3d}.rank.r3{background:var(--orange);color:#1f2d3d}
.facts{list-style:none;margin:0;padding:0}
.facts li{display:flex;gap:.625rem;padding:.3rem 0}
.facts.yes .icon{color:var(--green-ink)}
.facts.no .icon{color:var(--red-ink)}

svg.chart{width:100%;height:auto;display:block}
svg.chart text{fill:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
svg.chart .grid{stroke:var(--line);stroke-width:1}
svg.chart .s1,svg.chart .s2{fill:none;stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round}
svg.chart .s1{stroke:var(--s1)}
svg.chart .s2{stroke:var(--s2)}
svg.chart .d1{fill:var(--s1);stroke:var(--panel);stroke-width:2}
svg.chart .d2{fill:var(--s2);stroke:var(--panel);stroke-width:2}
svg.chart .hit{fill:transparent}
svg.chart .hit:hover{fill:var(--ink);opacity:.06}
.map{position:relative;margin-bottom:1rem}
.map svg{display:block;width:100%;height:auto}
.map{--m0:#eef1f5;--m1:#86b6e6;--m2:#5598d8;--m3:#2f7cc6;--m4:#1f609f;--m5:#123f6e;--city:#ff8c37}
@media (prefers-color-scheme:dark){.map{--m0:#2e2e37;--m1:#33679a;--m2:#3b80c0;--m3:#559ddf;--m4:#84bbee;--m5:#bcdcf8;--city:#ff9a52}}
.map use{stroke:var(--panel);stroke-width:.6;stroke-linejoin:round}
.map .m0{fill:var(--m0)}.map .m1{fill:var(--m1)}.map .m2{fill:var(--m2)}.map .m3{fill:var(--m3)}.map .m4{fill:var(--m4)}.map .m5{fill:var(--m5)}
.map a:hover use,.map a:focus-visible use{stroke:var(--ink);stroke-width:1.4}
.map a.city circle{fill:var(--city);stroke:var(--panel);stroke-width:2}
.map a.city:hover circle,.map a.city:focus-visible circle{stroke:var(--ink)}
.map a:focus-visible{outline:none}
.map .tip{position:absolute;z-index:2;pointer-events:none;background:var(--night);color:#e0e6ed;border-radius:.75rem;padding:.45rem .75rem;font-size:.85rem;line-height:1.35;white-space:nowrap;box-shadow:0 8px 20px -10px rgba(0,0,0,.5)}
.map .tip b{display:block;color:#fff}
.maplegend{display:flex;align-items:center;gap:.3rem;font-size:.8rem;color:var(--muted);margin-top:.5rem;flex-wrap:wrap}
.maplegend i{display:inline-block;width:1.4rem;height:.7rem;border-radius:.2rem}
.maplegend i.m1{background:var(--m1)}.maplegend i.m2{background:var(--m2)}.maplegend i.m3{background:var(--m3)}.maplegend i.m4{background:var(--m4)}.maplegend i.m5{background:var(--m5)}
.maplegend span:first-child{margin-right:.25rem}.maplegend .dot{margin-left:1rem;display:inline-flex;align-items:center;gap:.35rem}
.maplegend i.city{width:.7rem;height:.7rem;border-radius:50%;background:var(--city)}
.geo{max-height:30rem;overflow-y:auto;font-variant-numeric:tabular-nums;margin-bottom:.75rem}
.geo details{margin:0}
.georow{display:grid;grid-template-columns:minmax(0,1fr) 6rem 6rem;gap:.5rem;align-items:center;padding:.45rem .5rem;border-bottom:1px solid var(--line);font-size:1rem;color:var(--text)}
.georow.head{font-weight:700;color:var(--muted);font-size:.8rem;position:sticky;top:0;background:var(--panel);z-index:1}
.georow .num{text-align:right}
.georow .place{position:relative;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-left:.375rem}
.georow .place .bar{position:absolute;inset:1px auto 1px 0;background:var(--bar,var(--green));opacity:.3;border-radius:999px}
.georow .place a,.georow .place span{position:relative;color:var(--ink)}
.georow .place span.muted{color:var(--muted)}
.georow.l2 .place{margin-left:1.5rem}.georow.l3 .place{margin-left:3rem}
.georow.head{padding-left:1.6rem}
.georow.l1,.georow.l2,.georow.l3{padding-left:1.6rem}
summary.georow{cursor:pointer;position:relative;list-style:none}
summary.georow::-webkit-details-marker{display:none}
summary.georow::before{content:"";position:absolute;left:.55rem;top:50%;width:.4rem;height:.4rem;border-right:2px solid var(--muted);border-bottom:2px solid var(--muted);transform:translateY(-60%) rotate(-45deg)}
summary.georow.l2::before{left:2.05rem}
details[open]>summary.georow::before{transform:translateY(-75%) rotate(45deg)}
.crumbs{font-size:.95rem;color:var(--muted);margin-bottom:.5rem}
.stat small{color:var(--muted);font-size:.78rem}
.scroll{overflow-x:auto}
.tag{font-size:.78rem;font-weight:700;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:.2rem .6rem;white-space:nowrap}
.idrow{display:flex;gap:.625rem;align-items:center;flex-wrap:wrap}
.idrow input{flex:1 1 16rem;min-width:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
details{margin-top:.625rem}
summary{cursor:pointer;font-size:.9rem;color:var(--muted)}
.legend{display:flex;gap:1rem;font-size:.9rem;color:var(--muted)}
.legend i{display:inline-block;width:.75rem;height:.75rem;border-radius:50%;margin-right:.4rem}
.legend .k1{background:var(--s1)}
.legend .k2{background:var(--s2)}

@media (max-width:56rem){
  .shell{grid-template-columns:minmax(0,1fr)}
  .side{position:static;height:auto;padding:1rem 1rem 0;overflow:visible}
  .side .brand{margin-bottom:.5rem}
  .side nav{flex-direction:row;overflow-x:auto;padding-bottom:.25rem}
  .side nav a{white-space:nowrap;padding:.6rem 1rem}
  .byline{display:none}
  .topbar,.topbar.out{padding:.75rem 1rem 0}
  main{padding:1rem 1rem 4rem}
  .hero,.hero.red{grid-template-columns:minmax(0,1fr);padding:1.75rem 1.5rem}
  .hero .art{display:none}
  .polaroid{margin:0 auto}
}
`;

const PATHS = {
  projects: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="1.5" />
      <rect x="13" y="4" width="7" height="7" rx="1.5" />
      <rect x="4" y="13" width="7" height="7" rx="1.5" />
      <rect x="13" y="13" width="7" height="7" rx="1.5" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15.5" r="4" />
      <path d="M11 12.5 20 3.5M16.5 7 19 9.5M14 9.5l2 2" />
    </>
  ),
  shared: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.8-3.6 3.3-5.5 6.5-5.5s5.7 1.9 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.8c1.8.7 3 2.4 3.5 5.2" />
    </>
  ),
  shield: <path d="M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  chart: <path d="M5 20v-9M12 20V4M19 20v-7" />,
  person: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20.5c1.4-4 4.4-6 8-6s6.6 2 8 6" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  repeat: <path d="M4 11a8 8 0 0 1 14-4.3L20 9M20 4v5h-5M20 13a8 8 0 0 1-14 4.3L4 15M4 20v-5h5" />,
  layers: <path d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  bounce: <path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />,
  code: <path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" />,
  download: <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />,
  sliders: (
    <>
      <path d="M4 7h9.5M18.5 7H20M4 17h1.500M10.5 17H20" />
      <circle cx="16" cy="7" r="2.5" />
      <circle cx="8" cy="17" r="2.5" />
    </>
  ),
  arrow: <path d="M9 6l6 6-6 6" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 7.5v.01" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  cross: <path d="M6 6l12 12M18 6L6 18" />,
  trophy: (
    <path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7" />
  ),
} as const;

export type IconName = keyof typeof PATHS;

export const Icon: FC<{ name: IconName }> = ({ name }) => (
  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
    {PATHS[name]}
  </svg>
);

const Brand: FC = () => (
  <a class="brand" href="/">
    <span class="mark">
      <Icon name="chart" />
    </span>
    hack a track
  </a>
);

export type NavKey = "projects" | "leaderboard" | "tokens" | "api" | "shared" | "admins";

export const Layout: FC<{
  title: string;
  viewer?: Viewer | null;
  nav?: NavKey;
  children?: Child;
}> = ({ title, viewer, nav, children }) => {
  const item = (key: NavKey, href: string, icon: IconName, label: string) => (
    <a href={href} aria-current={nav === key ? "page" : undefined}>
      <Icon name={icon} />
      {label}
    </a>
  );
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title} · Hack a Track</title>
        <link rel="stylesheet" href="/app.css" />
      </head>
      <body>
        {viewer ? (
          <div class="shell">
            <aside class="side">
              <Brand />
              <a class="button cta" href="/projects/new">
                <Icon name="plus" />
                New project
              </a>
              <nav aria-label="Main">
                {item("projects", "/", "projects", "Projects")}
                {item("leaderboard", "/leaderboard", "trophy", "Leaderboard")}
                {item("tokens", "/tokens", "key", "Tokens & MCP")}
                {item("api", "/docs/api", "code", "API")}
                {viewer.isAdmin && item("shared", "/admin/projects", "shared", "Shared projects")}
                {viewer.role === "superadmin" &&
                  item("admins", "/admin/admins", "shield", "Admins")}
              </nav>
              <a class="byline" href="https://hackclub.com">
                <img src={FLAG} alt="" />
                <span>
                  A tool by <b>Hack Club</b>
                </span>
              </a>
            </aside>
            <div class="col">
              <header class="topbar">
                <span class="who">
                  <Icon name="person" />
                  {viewer.name || viewer.email}
                </span>
                <form method="post" action="/auth/logout">
                  <button type="submit" class="link">
                    Sign out
                  </button>
                </form>
              </header>
              <main>{children}</main>
            </div>
          </div>
        ) : (
          <div class="col">
            <header class="topbar out">
              <Brand />
              <div class="row">
                <a class="button quiet" href="/leaderboard">
                  <Icon name="trophy" />
                  Leaderboard
                </a>
                <a class="button quiet" href="/docs/api">
                  <Icon name="code" />
                  API
                </a>
                <a class="button" href="/auth/login">
                  Sign in
                </a>
              </div>
            </header>
            <main>{children}</main>
          </div>
        )}
      </body>
    </html>
  );
};
