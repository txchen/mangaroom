import fs from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";
import sharp from "sharp";

const OUT_ROOT = path.resolve(".work/sample-src");

const TONE_DEFS = `
  <defs>
    <pattern id="tone-light" width="10" height="10" patternUnits="userSpaceOnUse">
      <circle cx="5" cy="5" r="1.4" fill="#555555" />
    </pattern>
    <pattern id="tone-mid" width="8" height="8" patternUnits="userSpaceOnUse">
      <circle cx="4" cy="4" r="1.9" fill="#2e2e2e" />
    </pattern>
    <pattern id="tone-dark" width="7" height="7" patternUnits="userSpaceOnUse">
      <circle cx="3.5" cy="3.5" r="2.2" fill="#181818" />
    </pattern>
    <pattern id="hatch" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
      <line x1="0" y1="0" x2="0" y2="12" stroke="#2a2a2a" stroke-width="2" />
    </pattern>
    <pattern id="rain" width="18" height="36" patternUnits="userSpaceOnUse" patternTransform="rotate(14)">
      <line x1="6" y1="0" x2="6" y2="22" stroke="#888888" stroke-width="1.6" />
      <line x1="15" y1="14" x2="15" y2="34" stroke="#aaaaaa" stroke-width="1.2" />
    </pattern>
  </defs>
`;

function kiriCoverSvg({ volumeNum, subtitle, bgTop, bgBottom, accent, lantern }) {
  return `
<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="1600" viewBox="0 0 1100 1600">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${bgTop}" />
      <stop offset="62%" stop-color="${bgBottom}" />
      <stop offset="100%" stop-color="#0b1018" />
    </linearGradient>
    <radialGradient id="glow" cx="52%" cy="40%" r="44%">
      <stop offset="0%" stop-color="${lantern}" stop-opacity="0.78" />
      <stop offset="60%" stop-color="${accent}" stop-opacity="0.18" />
      <stop offset="100%" stop-color="${lantern}" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="1100" height="1600" fill="url(#sky)" />
  <circle cx="560" cy="640" r="390" fill="url(#glow)" />
  <circle cx="560" cy="620" r="142" fill="${lantern}" opacity="0.94" />
  <circle cx="560" cy="620" r="170" fill="none" stroke="${lantern}" stroke-opacity="0.28" stroke-width="4" />

  <!-- Distant mountain ridge -->
  <path d="M0 1030 L180 840 L390 950 L640 745 L880 935 L1100 820 L1100 1600 L0 1600 Z" fill="#131b29" opacity="0.92" />
  <!-- Viaduct arches across the mist -->
  <rect x="0" y="1030" width="1100" height="24" fill="#0d131f" />
  <path d="M80 1260 L80 1110 Q150 1054 220 1110 L220 1260 M320 1260 L320 1110 Q390 1054 460 1110 L460 1260 M560 1260 L560 1110 Q630 1054 700 1110 L700 1260 M800 1260 L800 1110 Q870 1054 940 1110 L940 1260" fill="none" stroke="#182234" stroke-width="26" />
  <!-- Lit commuter train cars -->
  <rect x="240" y="1002" width="610" height="28" rx="4" fill="#090d14" />
  <g fill="${lantern}">
    <rect x="262" y="1009" width="38" height="12" rx="2" />
    <rect x="314" y="1009" width="38" height="12" rx="2" />
    <rect x="366" y="1009" width="38" height="12" rx="2" />
    <rect x="444" y="1009" width="38" height="12" rx="2" />
    <rect x="496" y="1009" width="38" height="12" rx="2" />
    <rect x="548" y="1009" width="38" height="12" rx="2" />
    <rect x="626" y="1009" width="38" height="12" rx="2" />
    <rect x="678" y="1009" width="38" height="12" rx="2" />
    <rect x="730" y="1009" width="38" height="12" rx="2" />
    <rect x="790" y="1009" width="38" height="12" rx="2" />
  </g>

  <!-- Traditional rooftops silhouette -->
  <path d="M0 1255 L110 1185 L270 1225 L350 1120 L535 1172 L645 1085 L830 1152 L965 1196 L1100 1135 L1100 1600 L0 1600 Z" fill="#090d14" />
  <!-- Mist layers -->
  <rect x="0" y="965" width="1100" height="44" fill="#f1efe7" opacity="0.13" />
  <rect x="0" y="1095" width="1100" height="32" fill="#f1efe7" opacity="0.11" />
  <!-- Warm street lanterns -->
  <rect x="330" y="1165" width="26" height="46" rx="8" fill="${accent}" />
  <rect x="742" y="1152" width="26" height="46" rx="8" fill="${accent}" />
  <circle cx="343" cy="1188" r="38" fill="${accent}" opacity="0.22" />
  <circle cx="755" cy="1175" r="38" fill="${accent}" opacity="0.22" />

  <!-- Editorial border -->
  <rect x="52" y="52" width="996" height="1496" fill="none" stroke="#eceae4" stroke-opacity="0.38" stroke-width="3" />

  <!-- Header & Volume Badge -->
  <text x="96" y="148" fill="${accent}" font-family="serif" font-size="34" font-weight="700" letter-spacing="8">MIST TOWN CHRONICLES</text>
  <text x="96" y="258" fill="#f5f2ea" font-family="serif" font-size="112" font-weight="700">Kiri no Machi</text>
  <text x="96" y="330" fill="#d8d4c8" font-family="sans-serif" font-size="34" letter-spacing="4">${subtitle}</text>

  <rect x="856" y="102" width="148" height="148" rx="14" fill="${accent}" />
  <text x="930" y="158" text-anchor="middle" fill="#0d0f14" font-family="sans-serif" font-size="28" font-weight="700">VOL</text>
  <text x="930" y="224" text-anchor="middle" fill="#0d0f14" font-family="serif" font-size="76" font-weight="700">${volumeNum}</text>

  <!-- Footer -->
  <text x="96" y="1488" fill="#eceae4" font-family="sans-serif" font-size="32" letter-spacing="5">HARUKA SATO</text>
  <text x="1004" y="1488" text-anchor="end" fill="${lantern}" font-family="sans-serif" font-size="28" letter-spacing="3">MANGAROOM PRESS</text>
</svg>`;
}

function akaneCoverSvg({ volumeNum, subtitle }) {
  return `
<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="1600" viewBox="0 0 1100 1600">
  <defs>
    <linearGradient id="dusk" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1b1433" />
      <stop offset="44%" stop-color="#6b1d3d" />
      <stop offset="76%" stop-color="#d44d3c" />
      <stop offset="100%" stop-color="#f29b4b" />
    </linearGradient>
    <radialGradient id="sun-halo" cx="50%" cy="56%" r="44%">
      <stop offset="0%" stop-color="#ffe6a3" stop-opacity="0.9" />
      <stop offset="50%" stop-color="#f57c42" stop-opacity="0.35" />
      <stop offset="100%" stop-color="#6b1d3d" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="1100" height="1600" fill="url(#dusk)" />
  <circle cx="550" cy="880" r="420" fill="url(#sun-halo)" />
  <circle cx="550" cy="880" r="190" fill="#ffd98a" opacity="0.95" />

  <!-- Concentric radio signal arcs -->
  <g fill="none" stroke="#ffe7b8" stroke-opacity="0.36" stroke-width="5">
    <circle cx="550" cy="660" r="95" stroke-dasharray="28 18" />
    <circle cx="550" cy="660" r="175" stroke-dasharray="40 22" />
    <circle cx="550" cy="660" r="265" stroke-dasharray="54 26" />
    <circle cx="550" cy="660" r="360" stroke-dasharray="68 30" />
  </g>

  <!-- Central broadcast lattice tower -->
  <path d="M550 560 L470 1320 M550 560 L630 1320 M512 860 L588 860 M498 990 L602 990 M484 1120 L616 1120 M528 730 L572 730 M512 860 L602 990 M588 860 L498 990 M498 990 L616 1120 M602 990 L484 1120" stroke="#161026" stroke-width="11" stroke-linecap="round" />
  <circle cx="550" cy="560" r="16" fill="#fff2cc" />

  <!-- Dense Tokyo-style rooftop skyline silhouette -->
  <path d="M0 1230 L70 1230 L70 1130 L160 1130 L160 1190 L235 1190 L235 1070 L345 1070 L345 1210 L420 1210 L420 1150 L500 1150 L500 1240 L610 1240 L610 1125 L710 1125 L710 1195 L790 1195 L790 1055 L915 1055 L915 1185 L995 1185 L995 1110 L1100 1110 L1100 1600 L0 1600 Z" fill="#130e20" />

  <!-- Warm lit office windows -->
  <g fill="#ffd27d" opacity="0.82">
    <rect x="255" y="1100" width="22" height="16" />
    <rect x="295" y="1100" width="22" height="16" />
    <rect x="255" y="1135" width="22" height="16" />
    <rect x="815" y="1090" width="24" height="16" />
    <rect x="860" y="1090" width="24" height="16" />
    <rect x="815" y="1128" width="24" height="16" />
    <rect x="635" y="1158" width="20" height="14" />
    <rect x="670" y="1158" width="20" height="14" />
  </g>

  <!-- Overhead power cables -->
  <path d="M0 1040 Q550 1130 1100 1015" fill="none" stroke="#130e20" stroke-width="5" />
  <path d="M0 1075 Q550 1165 1100 1055" fill="none" stroke="#130e20" stroke-width="3" />

  <!-- Sharp editorial frame -->
  <rect x="48" y="48" width="1004" height="1504" fill="none" stroke="#fff3db" stroke-opacity="0.45" stroke-width="3" />

  <!-- Title block -->
  <rect x="92" y="96" width="276" height="44" rx="6" fill="#ffd27d" />
  <text x="230" y="128" text-anchor="middle" fill="#1b1433" font-family="monospace" font-size="25" font-weight="700" letter-spacing="3">FM 78.4 MHz</text>

  <text x="92" y="252" fill="#fff7e8" font-family="sans-serif" font-size="114" font-weight="900" letter-spacing="2">AKANE</text>
  <text x="92" y="356" fill="#ffd27d" font-family="sans-serif" font-size="108" font-weight="900" letter-spacing="8">SIGNAL</text>
  <text x="96" y="422" fill="#ffe7d0" font-family="sans-serif" font-size="32" letter-spacing="4">${subtitle}</text>

  <rect x="858" y="98" width="146" height="146" rx="14" fill="#130e20" stroke="#ffd27d" stroke-width="4" />
  <text x="931" y="152" text-anchor="middle" fill="#ffd27d" font-family="sans-serif" font-size="26" font-weight="700">VOL</text>
  <text x="931" y="220" text-anchor="middle" fill="#fff7e8" font-family="sans-serif" font-size="74" font-weight="900">${volumeNum}</text>

  <!-- Footer -->
  <text x="96" y="1488" fill="#fff3db" font-family="sans-serif" font-size="32" letter-spacing="5">RENJI TAKAHASHI</text>
  <text x="1004" y="1488" text-anchor="end" fill="#ffd27d" font-family="sans-serif" font-size="28" letter-spacing="3">MANGAROOM PRESS</text>
</svg>`;
}

const KIRI_DIALOGUE = [
  ["THE LAST LOCAL?", "IT NEVER STOPS HERE."],
  ["FOLLOW THE LANTERN", "BEFORE THE FOG CLOSES."],
  ["LISTEN—THE BELL", "FROM PLATFORM ZERO."],
  ["WHO LEFT THIS", "TICKET AT THE GATE?"],
  ["HOLD ON. THE TRACKS", "END AT THE PIER."],
  ["EVERY HARBOR KEEPS", "ONE UNMARKED TRAIN."],
];

const AKANE_DIALOGUE = [
  ["78.4 MHz IS LIVE", "AGAIN TONIGHT."],
  ["LOCK THE ROOFTOP", "ANTENNA SOUTH-WEST."],
  ["THAT CARRIER WAVE—", "IT'S FROM THE BAY."],
  ["RECORD EVERYTHING", "BEFORE SUNDOWN."],
  ["WAIT... SOMEONE IS", "ANSWERING OUR CALL."],
  ["MEET AT TOWER FOUR", "WHEN THE SIGNAL PEAKS."],
];

function monoPageSvg({ seriesKey, volumeNum, pageNum, totalPages }) {
  const variant = pageNum % 4;
  const lines =
    seriesKey === "akane"
      ? AKANE_DIALOGUE[pageNum % AKANE_DIALOGUE.length]
      : KIRI_DIALOGUE[pageNum % KIRI_DIALOGUE.length];
  const chapterTag =
    seriesKey === "akane"
      ? `BAND ${volumeNum} · CH.${String(Math.ceil(pageNum / 4)).padStart(2, "0")}`
      : `VOL ${volumeNum} · SCENE ${String(pageNum - 1).padStart(2, "0")}`;
  const pageTag = `PAGE ${String(pageNum).padStart(2, "0")} / ${String(totalPages).padStart(2, "0")}`;
  const toneTop = seriesKey === "akane" ? "url(#tone-mid)" : "url(#tone-light)";

  // Generous outer white margins (~11.8% left/right, ~10.8% top/bottom: art lives in x:130..970, y:174..1426)
  // so automatic cropBox detects crisp outer margins and Margin Crop toggle zooms noticeably.
  const panels =
    variant === 0
      ? `
        <!-- Top wide establishing panel -->
        <rect x="130" y="174" width="840" height="390" fill="#f5f5f5" stroke="#111" stroke-width="6" />
        <rect x="130" y="174" width="840" height="190" fill="${toneTop}" />
        <path d="M130 564 L250 370 L420 445 L590 315 L770 430 L970 340 L970 564 Z" fill="#232323" />
        <line x1="130" y1="305" x2="970" y2="245" stroke="#111" stroke-width="3" />
        <circle cx="315" cy="290" r="64" fill="#ffffff" stroke="#111" stroke-width="5" />
        <!-- Speech bubble with tail -->
        <path d="M625 220 Q760 190 895 220 Q935 280 885 335 Q760 365 655 335 L615 375 L635 320 Q590 275 625 220 Z" fill="#ffffff" stroke="#111" stroke-width="4.5" />
        <text x="760" y="272" text-anchor="middle" fill="#111" font-family="sans-serif" font-size="25" font-weight="700">${lines[0]}</text>
        <text x="760" y="308" text-anchor="middle" fill="#111" font-family="sans-serif" font-size="24">${lines[1]}</text>

        <!-- Middle twin panels -->
        <rect x="130" y="592" width="404" height="412" fill="#ececec" stroke="#111" stroke-width="6" />
        <rect x="130" y="592" width="404" height="412" fill="url(#rain)" opacity="0.65" />
        <polygon points="145,998 275,710 390,835 518,655 518,998" fill="#1e1e1e" />
        <rect x="154" y="616" width="236" height="54" fill="#ffffff" stroke="#111" stroke-width="3.5" />
        <text x="272" y="652" text-anchor="middle" fill="#111" font-family="monospace" font-size="24" font-weight="700">${chapterTag}</text>

        <rect x="566" y="592" width="404" height="412" fill="#fafafa" stroke="#111" stroke-width="6" />
        <rect x="566" y="790" width="404" height="214" fill="url(#tone-light)" />
        <!-- Character silhouette + motion lines -->
        <circle cx="768" cy="835" r="56" fill="#1a1a1a" />
        <path d="M680 1004 Q768 890 856 1004 Z" fill="#1a1a1a" />
        <ellipse cx="768" cy="690" rx="146" ry="64" fill="#ffffff" stroke="#111" stroke-width="4" />
        <text x="768" y="698" text-anchor="middle" fill="#111" font-family="sans-serif" font-size="24" font-weight="700">${seriesKey === "akane" ? "SIGNAL LOCKED" : "APPROACHING..."}</text>

        <!-- Bottom dramatic ink panel -->
        <rect x="130" y="1032" width="840" height="394" fill="#1a1a1a" stroke="#111" stroke-width="6" />
        <g stroke="#ffffff" stroke-opacity="0.38" stroke-width="3">
          <line x1="130" y1="1080" x2="970" y2="1220" />
          <line x1="130" y1="1150" x2="970" y2="1260" />
          <line x1="130" y1="1250" x2="970" y2="1140" />
          <line x1="130" y1="1340" x2="970" y2="1190" />
        </g>
        <rect x="166" y="1076" width="380" height="92" fill="#ffffff" stroke="#111" stroke-width="4" />
        <text x="356" y="1134" text-anchor="middle" fill="#111" font-family="serif" font-size="34" font-weight="700">${seriesKey === "akane" ? "BZZZT—78.4!" : "CLANG... CLANG..."}</text>
        <rect x="646" y="1316" width="292" height="76" fill="#ffffff" stroke="#111" stroke-width="4" />
        <text x="792" y="1365" text-anchor="middle" fill="#111" font-family="monospace" font-size="29" font-weight="700">${pageTag}</text>
      `
      : variant === 1
        ? `
        <!-- Tall left focus + vertical narrow right panel (classic RTL flow) -->
        <rect x="130" y="174" width="526" height="584" fill="#f7f7f7" stroke="#111" stroke-width="6" />
        <rect x="130" y="174" width="526" height="290" fill="url(#tone-light)" />
        <circle cx="392" cy="466" r="142" fill="#d8d8d8" stroke="#111" stroke-width="5" />
        <circle cx="392" cy="466" r="92" fill="url(#hatch)" stroke="#111" stroke-width="3" />
        <ellipse cx="340" cy="272" rx="164" ry="64" fill="#ffffff" stroke="#111" stroke-width="4" />
        <text x="340" y="268" text-anchor="middle" fill="#111" font-family="sans-serif" font-size="23" font-weight="700">${lines[0]}</text>
        <text x="340" y="298" text-anchor="middle" fill="#111" font-family="sans-serif" font-size="22">${lines[1]}</text>

        <rect x="686" y="174" width="284" height="584" fill="#171717" stroke="#111" stroke-width="6" />
        <rect x="708" y="202" width="240" height="528" fill="none" stroke="#666" stroke-width="2" stroke-dasharray="10 8" />
        <text x="828" y="466" text-anchor="middle" fill="#f2f2f2" font-family="serif" font-size="38" letter-spacing="4" writing-mode="tb">${seriesKey === "akane" ? "ROOFTOP RELAY" : "MIST STATION"}</text>

        <!-- Large bottom atmospheric panel -->
        <rect x="130" y="788" width="840" height="638" fill="#efefef" stroke="#111" stroke-width="6" />
        <rect x="130" y="788" width="840" height="310" fill="url(#tone-mid)" opacity="0.5" />
        <path d="M130 1230 Q430 1015 970 1210 L970 1426 L130 1426 Z" fill="#2c2c2c" />
        <line x1="130" y1="1120" x2="970" y2="1120" stroke="#111" stroke-width="5" />
        <rect x="170" y="832" width="380" height="106" rx="18" fill="#ffffff" stroke="#111" stroke-width="4.5" />
        <text x="360" y="896" text-anchor="middle" fill="#111" font-family="sans-serif" font-size="28" font-weight="700">${chapterTag}</text>
        <rect x="646" y="1316" width="292" height="76" fill="#ffffff" stroke="#111" stroke-width="4" />
        <text x="792" y="1365" text-anchor="middle" fill="#111" font-family="monospace" font-size="29" font-weight="700">${pageTag}</text>
      `
        : variant === 2
          ? `
        <!-- Top dark banner -->
        <rect x="130" y="174" width="840" height="290" fill="#151515" stroke="#111" stroke-width="6" />
        <g stroke="#ffffff" stroke-opacity="0.22" stroke-width="3">
          <line x1="130" y1="174" x2="550" y2="319" />
          <line x1="970" y1="174" x2="550" y2="319" />
          <line x1="130" y1="464" x2="550" y2="319" />
          <line x1="970" y1="464" x2="550" y2="319" />
        </g>
        <text x="550" y="336" text-anchor="middle" fill="#f8f8f8" font-family="serif" font-size="50" font-weight="700" letter-spacing="6">${seriesKey === "akane" ? "STATIC BREAKS" : "SILENT ALLEY"}</text>

        <!-- Three vertical reaction panels -->
        <rect x="130" y="494" width="262" height="512" fill="#f3f3f3" stroke="#111" stroke-width="6" />
        <rect x="130" y="750" width="262" height="256" fill="url(#tone-light)" />
        <circle cx="261" cy="700" r="68" fill="#ffffff" stroke="#111" stroke-width="5" />

        <rect x="419" y="494" width="262" height="512" fill="#e6e6e6" stroke="#111" stroke-width="6" />
        <rect x="419" y="494" width="262" height="512" fill="url(#hatch)" opacity="0.35" />
        <circle cx="550" cy="740" r="88" fill="#1e1e1e" />
        <circle cx="550" cy="740" r="36" fill="#ffffff" />

        <rect x="708" y="494" width="262" height="512" fill="#f6f6f6" stroke="#111" stroke-width="6" />
        <rect x="708" y="494" width="262" height="250" fill="url(#tone-mid)" opacity="0.4" />
        <polygon points="730,980 839,650 948,980" fill="#222222" />

        <!-- Bottom dialogue panel -->
        <rect x="130" y="1036" width="840" height="390" fill="#fafafa" stroke="#111" stroke-width="6" />
        <rect x="130" y="1280" width="840" height="146" fill="url(#tone-light)" />
        <ellipse cx="350" cy="1175" rx="185" ry="74" fill="#ffffff" stroke="#111" stroke-width="4.5" />
        <text x="350" y="1168" text-anchor="middle" fill="#111" font-family="sans-serif" font-size="24" font-weight="700">${lines[0]}</text>
        <text x="350" y="1202" text-anchor="middle" fill="#111" font-family="sans-serif" font-size="23">${lines[1]}</text>
        <rect x="646" y="1316" width="292" height="76" fill="#111111" />
        <text x="792" y="1365" text-anchor="middle" fill="#ffffff" font-family="monospace" font-size="29" font-weight="700">${pageTag}</text>
      `
          : `
        <!-- Top panoramic landscape panel -->
        <rect x="130" y="174" width="840" height="598" fill="#f0f0f0" stroke="#111" stroke-width="6" />
        <rect x="130" y="174" width="840" height="340" fill="url(#tone-light)" />
        <polygon points="130,772 360,400 555,560 760,320 970,772" fill="#222222" />
        <path d="M130 620 Q550 540 970 610" fill="none" stroke="#ffffff" stroke-width="5" />
        <ellipse cx="755" cy="292" rx="166" ry="72" fill="#ffffff" stroke="#111" stroke-width="4.5" />
        <text x="755" y="286" text-anchor="middle" fill="#111" font-family="sans-serif" font-size="24" font-weight="700">${lines[0]}</text>
        <text x="755" y="318" text-anchor="middle" fill="#111" font-family="sans-serif" font-size="22">${lines[1]}</text>

        <!-- Bottom split: high-contrast ink left + dialogue right -->
        <rect x="130" y="802" width="404" height="624" fill="#1c1c1c" stroke="#111" stroke-width="6" />
        <circle cx="332" cy="1080" r="118" fill="#f0f0f0" />
        <circle cx="332" cy="1080" r="88" fill="url(#tone-dark)" />
        <rect x="164" y="840" width="240" height="58" fill="#ffffff" />
        <text x="284" y="878" text-anchor="middle" fill="#111" font-family="monospace" font-size="24" font-weight="700">${chapterTag}</text>

        <rect x="566" y="802" width="404" height="624" fill="#f8f8f8" stroke="#111" stroke-width="6" />
        <rect x="566" y="802" width="404" height="300" fill="url(#rain)" opacity="0.55" />
        <path d="M566 1240 L690 1050 L820 1160 L970 980 L970 1426 L566 1426 Z" fill="#323232" />
        <rect x="626" y="1316" width="296" height="76" fill="#ffffff" stroke="#111" stroke-width="4" />
        <text x="774" y="1365" text-anchor="middle" fill="#111" font-family="monospace" font-size="29" font-weight="700">${pageTag}</text>
      `;

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="1600" viewBox="0 0 1100 1600">
  ${TONE_DEFS}
  <rect width="1100" height="1600" fill="#ffffff" />
  ${panels}
</svg>`;
}

function spreadPageSvg({ seriesKey, volumeNum, pageNum, totalPages, title }) {
  const isAkane = seriesKey === "akane";
  return `
<svg xmlns="http://www.w3.org/2000/svg" width="2200" height="1600" viewBox="0 0 2200 1600">
  ${TONE_DEFS}
  <rect width="2200" height="1600" fill="#ffffff" />
  <!-- Panoramic double-page artwork with subtle outer white margin -->
  <rect x="110" y="130" width="1980" height="1340" fill="${isAkane ? "#161616" : "#1d1d1d"}" stroke="#111" stroke-width="8" />
  <rect x="110" y="130" width="1980" height="620" fill="url(#tone-dark)" opacity="0.5" />

  <!-- Speedlines radiating from center -->
  <g stroke="#ffffff" stroke-opacity="0.22" stroke-width="4">
    <line x1="110" y1="220" x2="1100" y2="640" />
    <line x1="110" y1="520" x2="1100" y2="640" />
    <line x1="110" y1="840" x2="1100" y2="640" />
    <line x1="2090" y1="220" x2="1100" y2="640" />
    <line x1="2090" y1="520" x2="1100" y2="640" />
    <line x1="2090" y1="840" x2="1100" y2="640" />
  </g>

  <!-- Central moon / broadcast beacon -->
  <circle cx="1100" cy="640" r="245" fill="#f3f3f3" />
  <circle cx="1100" cy="640" r="192" fill="url(#tone-light)" />
  ${
    isAkane
      ? `<circle cx="1100" cy="640" r="330" fill="none" stroke="#ffffff" stroke-opacity="0.45" stroke-width="5" stroke-dasharray="28 18" />
         <circle cx="1100" cy="640" r="430" fill="none" stroke="#ffffff" stroke-opacity="0.3" stroke-width="4" stroke-dasharray="36 24" />`
      : ""
  }

  <!-- Horizon mountains / skyline -->
  <path d="M110 1090 L430 760 L780 960 L1100 695 L1440 945 L1760 735 L2090 1050 L2090 1470 L110 1470 Z" fill="#2c2c2c" />

  <!-- Bridge truss / rail span crossing entire center gutter -->
  <rect x="110" y="1020" width="1980" height="46" fill="#0f0f0f" />
  <line x1="110" y1="1020" x2="2090" y2="1020" stroke="#efefef" stroke-width="6" />
  <line x1="400" y1="1066" x2="400" y2="1470" stroke="#111" stroke-width="34" />
  <line x1="1100" y1="1066" x2="1100" y2="1470" stroke="#111" stroke-width="34" />
  <line x1="1800" y1="1066" x2="1800" y2="1470" stroke="#111" stroke-width="34" />
  ${
    isAkane
      ? `<path d="M400 1020 Q750 760 1100 1020 Q1450 760 1800 1020" fill="none" stroke="#f0f0f0" stroke-width="8" />`
      : `<rect x="640" y="990" width="920" height="30" fill="#0e0e0e" />
         <rect x="670" y="998" width="44" height="12" fill="#f5f5f5" />
         <rect x="740" y="998" width="44" height="12" fill="#f5f5f5" />
         <rect x="810" y="998" width="44" height="12" fill="#f5f5f5" />
         <rect x="1030" y="998" width="44" height="12" fill="#f5f5f5" />
         <rect x="1100" y="998" width="44" height="12" fill="#f5f5f5" />
         <rect x="1320" y="998" width="44" height="12" fill="#f5f5f5" />
         <rect x="1390" y="998" width="44" height="12" fill="#f5f5f5" />`
  }

  <!-- Subtle center gutter guide -->
  <line x1="1100" y1="130" x2="1100" y2="1470" stroke="#ffffff" stroke-opacity="0.22" stroke-width="3" stroke-dasharray="14 14" />

  <!-- Title & Spread Marker -->
  <rect x="620" y="206" width="960" height="122" fill="#ffffff" stroke="#111" stroke-width="6" />
  <text x="1100" y="284" text-anchor="middle" fill="#111" font-family="serif" font-size="50" font-weight="700" letter-spacing="4">${title}</text>

  <rect x="790" y="1316" width="620" height="90" fill="#ffffff" stroke="#111" stroke-width="5" />
  <text x="1100" y="1374" text-anchor="middle" fill="#111" font-family="monospace" font-size="33" font-weight="700">VOL ${volumeNum} · DOUBLE SPREAD · P.${String(pageNum).padStart(2, "0")}/${String(totalPages).padStart(2, "0")}</text>
</svg>`;
}

async function renderSvgToPng(svg) {
  return sharp(Buffer.from(svg)).png({ compressionLevel: 6 }).toBuffer();
}

async function buildKiriVol1Cbz(destPath) {
  // Vol 1: 1 color cover + 22 monochrome pages + 2 spreads = 25 pages total.
  const totalPages = 25;
  const spreadPages = new Set([10, 20]); // 1-indexed page numbers 10 and 20
  const files = {};

  const coverPng = await renderSvgToPng(
    kiriCoverSvg({
      volumeNum: 1,
      subtitle: "THE LANTERN TRAIN",
      bgTop: "#13233a",
      bgBottom: "#254059",
      accent: "#e3814f",
      lantern: "#f6c675",
    }),
  );
  files["001_cover.png"] = new Uint8Array(coverPng);

  for (let p = 2; p <= totalPages; p++) {
    const pad = String(p).padStart(3, "0");
    if (spreadPages.has(p)) {
      const png = await renderSvgToPng(
        spreadPageSvg({
          seriesKey: "kiri",
          volumeNum: 1,
          pageNum: p,
          totalPages,
          title: p === 10 ? "CROSSING THE MIST VIADUCT" : "MIDNIGHT SHRINE OVERLOOK",
        }),
      );
      files[`${pad}_spread.png`] = new Uint8Array(png);
    } else {
      const png = await renderSvgToPng(
        monoPageSvg({ seriesKey: "kiri", volumeNum: 1, pageNum: p, totalPages }),
      );
      files[`${pad}_page.png`] = new Uint8Array(png);
    }
  }

  const zipped = zipSync(files, { level: 0 });
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.writeFile(destPath, Buffer.from(zipped));
  return totalPages;
}

async function buildKiriVol2Cbz(destPath) {
  // Vol 2: 1 color cover + 12 monochrome pages + 1 spread = 14 pages total.
  const totalPages = 14;
  const spreadPages = new Set([8]);
  const files = {};

  const coverPng = await renderSvgToPng(
    kiriCoverSvg({
      volumeNum: 2,
      subtitle: "THE HARBOR BELL",
      bgTop: "#1f1838",
      bgBottom: "#3d2c59",
      accent: "#d99f45",
      lantern: "#f4b97c",
    }),
  );
  files["001_cover.png"] = new Uint8Array(coverPng);

  for (let p = 2; p <= totalPages; p++) {
    const pad = String(p).padStart(3, "0");
    if (spreadPages.has(p)) {
      const png = await renderSvgToPng(
        spreadPageSvg({
          seriesKey: "kiri",
          volumeNum: 2,
          pageNum: p,
          totalPages,
          title: "DAWN AT THE OUTER BREAKWATER",
        }),
      );
      files[`${pad}_spread.png`] = new Uint8Array(png);
    } else {
      const png = await renderSvgToPng(
        monoPageSvg({ seriesKey: "kiri", volumeNum: 2, pageNum: p, totalPages }),
      );
      files[`${pad}_page.png`] = new Uint8Array(png);
    }
  }

  const zipped = zipSync(files, { level: 0 });
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.writeFile(destPath, Buffer.from(zipped));
  return totalPages;
}

function buildComicInfoXml({ series, writer, summary, title, number }) {
  return `<?xml version="1.0" encoding="utf-8"?>
<ComicInfo>
  <Series>${series}</Series>
  <Writer>${writer}</Writer>
  <Summary>${summary}</Summary>
  <Title>${title}</Title>
  <Number>${number}</Number>
</ComicInfo>
`;
}

async function buildAkaneChapterCbz(destPath, { number, title, totalPages, spreadPages = [] }) {
  const spreadSet = new Set(spreadPages);
  const files = {};

  const comicInfo = buildComicInfoXml({
    series: "Akane Signal",
    writer: "Renji Takahashi",
    summary:
      "Two rooftop radio club students intercept a twilight broadcast repeating coordinates across the bay.",
    title,
    number,
  });
  files["ComicInfo.xml"] = new TextEncoder().encode(comicInfo);

  for (let p = 1; p <= totalPages; p++) {
    const pad = String(p).padStart(3, "0");
    if (spreadSet.has(p)) {
      const png = await renderSvgToPng(
        spreadPageSvg({
          seriesKey: "akane",
          volumeNum: number,
          pageNum: p,
          totalPages,
          title: "OVER THE RED BAY BRIDGE",
        }),
      );
      files[`${pad}_spread.png`] = new Uint8Array(png);
    } else {
      const png = await renderSvgToPng(
        monoPageSvg({
          seriesKey: "akane",
          volumeNum: number,
          pageNum: p,
          totalPages,
        }),
      );
      files[`${pad}_page.png`] = new Uint8Array(png);
    }
  }

  const zipped = zipSync(files, { level: 0 });
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.writeFile(destPath, Buffer.from(zipped));
  return totalPages;
}

async function main() {
  const kiriDir = path.join(OUT_ROOT, "kiri-no-machi");
  const akaneDir = path.join(OUT_ROOT, "akane-signal");
  await fs.rm(kiriDir, { recursive: true, force: true });
  await fs.rm(akaneDir, { recursive: true, force: true });
  await Promise.all([
    fs.mkdir(kiriDir, { recursive: true }),
    fs.mkdir(akaneDir, { recursive: true }),
  ]);

  const kiriVol1Path = path.join(kiriDir, "Kiri no Machi Vol. 01 - The Lantern Train.cbz");
  const kiriVol2Path = path.join(kiriDir, "Kiri no Machi Vol. 02 - The Harbor Bell.cbz");

  const akaneCoverWebp = await sharp(
    Buffer.from(
      akaneCoverSvg({
        volumeNum: 1,
        subtitle: "FREQUENCY 78.4",
      }),
    ),
  )
    .webp({ quality: 86 })
    .toBuffer();
  await fs.writeFile(path.join(akaneDir, "cover.webp"), akaneCoverWebp);

  const [kiriV1Count, kiriV2Count, akaneC1Count, akaneC2Count, akaneC25Count] = await Promise.all([
    buildKiriVol1Cbz(kiriVol1Path),
    buildKiriVol2Cbz(kiriVol2Path),
    buildAkaneChapterCbz(path.join(akaneDir, "Ch. 01 - Static at Dusk.cbz"), {
      number: 1,
      title: "Static at Dusk",
      totalPages: 8,
    }),
    buildAkaneChapterCbz(path.join(akaneDir, "Ch. 02 - Rooftop Frequency.cbz"), {
      number: 2,
      title: "Rooftop Frequency",
      totalPages: 8,
      spreadPages: [5],
    }),
    buildAkaneChapterCbz(path.join(akaneDir, "Ch. 02.5 - Midnight Extra.cbz"), {
      number: 2.5,
      title: "Midnight Extra",
      totalPages: 6,
    }),
  ]);

  const mixedDir = path.join(OUT_ROOT, "late-edition");
  await fs.rm(mixedDir, { recursive: true, force: true });
  for (const [i, name] of ["Vol. 12", "Ch. 1.5"].entries()) {
    const dir = path.join(mixedDir, name);
    await fs.mkdir(dir, { recursive: true });
    await sharp(akaneCoverWebp)
      .resize(480 + i * 20)
      .toFile(path.join(dir, "01.webp"));
  }

  const plan = {
    version: 1,
    series: [
      {
        input: path.relative(process.cwd(), mixedDir),
        seriesSlug: "late-edition",
        title: "Late Edition",
      },
      {
        input: path.relative(process.cwd(), kiriDir),
        seriesSlug: "kiri-no-machi",
        title: "Kiri no Machi",
        author: "Haruka Sato",
        originalTitle: "霧の街",
        status: "completed",
        tags: ["Mystery", "Adventure"],
        description:
          "A quiet coastal rail town veiled in evening fog, where a stray courier follows unmarked lantern stops.",
        unitKind: "volume",
      },
      {
        input: path.relative(process.cwd(), akaneDir),
        seriesSlug: "akane-signal",
        // Title, author, description, and unitKind auto-detected from ComicInfo.xml + Suwayomi layout!
      },
    ],
  };

  const planPath = path.join(OUT_ROOT, "ingest-plan.json");
  await fs.writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`);
  console.log(
    `Generated sample manga: Late Edition (mixed) + Kiri no Machi (Vol 1: ${kiriV1Count}p, Vol 2: ${kiriV2Count}p, Tankobon .cbz) + Akane Signal (Ch 1: ${akaneC1Count}p, Ch 2: ${akaneC2Count}p, Ch 2.5: ${akaneC25Count}p, Suwayomi + ComicInfo.xml) -> ${planPath}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
