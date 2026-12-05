/*
 * renderIcons
 * Renders the launcher, adaptive, monochrome and splash images into assets/: the flat graphite dumbbell (the original app's vector drawable) over a silver sky with a layered mountain range for the "Trek", plus a silver dumbbell for the dark-mode splash. Needs sharp, which is not a project dependency: run `npm install --no-save sharp` first, then `node scripts/renderIcons.js [outDir]`.
 */
const sharp = require('sharp');
const path = require('path');

const SIZE = 1024;
const GRID = 108;
const CENTER = GRID / 2;

// Android launchers show only the centre 72 units of the 108-unit adaptive canvas; icon.png uses the same window so iOS frames the mark like Android does.
const VISIBLE_BOX = '18 18 72 72';

const SKY_LIGHT = '#EEF0F3';
const SKY_DARK = '#C3C9D0';
const SNOW = '#F7F8FA';
const FAR_RANGE_TOP = '#A9B1BA';
const FAR_RANGE_BOTTOM = '#98A0A9';
const NEAR_RANGE_TOP = '#838C96';
const NEAR_RANGE_BOTTOM = '#6F7882';
const GRAPHITE = '#2F353B';
// Graphite would vanish on the dark splash background (the app's dark theme background), so the dark splash uses the sky's silver instead.
const DARK_SPLASH_MARK = SKY_DARK;

// The original mark spans 40 units from the centre, past the 36-unit circle launchers show, so it is shrunk into the 33-unit safe zone.
const MARK_SCALE = 0.8;

// The dumbbell drawn in the 108-unit adaptive-icon grid, tilted like the original mark.
function dumbbell(fill)
{
    return `
<g transform="translate(${CENTER} ${CENTER}) scale(${MARK_SCALE}) translate(${-CENTER} ${-CENTER})">
  <g transform="rotate(-30 ${CENTER} ${CENTER})" fill="${fill}">
    <path d="M30,51h48v6h-48z"/>
    <path d="M31,40a3,3 0 0 1 3,3v22a3,3 0 0 1 -3,3h-5a3,3 0 0 1 -3,-3v-22a3,3 0 0 1 3,-3z"/>
    <path d="M82,40a3,3 0 0 1 3,3v22a3,3 0 0 1 -3,3h-5a3,3 0 0 1 -3,-3v-22a3,3 0 0 1 3,-3z"/>
    <path d="M20,45a2,2 0 0 1 2,2v14a2,2 0 0 1 -2,2h-3a2,2 0 0 1 -2,-2v-14a2,2 0 0 1 2,-2z"/>
    <path d="M91,45a2,2 0 0 1 2,2v14a2,2 0 0 1 -2,2h-3a2,2 0 0 1 -2,-2v-14a2,2 0 0 1 2,-2z"/>
  </g>
</g>`;
}

// A pale sky behind two flat ranges: the far range is lighter and carries the snow cap, the near range is darker so the layers read as depth without any shading.
const background = `
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0.4" y2="1">
    <stop offset="0" stop-color="${SKY_LIGHT}"/>
    <stop offset="1" stop-color="${SKY_DARK}"/>
  </linearGradient>
  <linearGradient id="farRange" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${FAR_RANGE_TOP}"/>
    <stop offset="1" stop-color="${FAR_RANGE_BOTTOM}"/>
  </linearGradient>
  <linearGradient id="nearRange" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${NEAR_RANGE_TOP}"/>
    <stop offset="1" stop-color="${NEAR_RANGE_BOTTOM}"/>
  </linearGradient>
</defs>
<path fill="url(#sky)" d="M0,0h108v108h-108z"/>
<path fill="url(#farRange)" d="M0,72 L18,58 L28,64 L44,44 L58,62 L68,55 L84,67 L108,60 L108,108 L0,108 Z"/>
<path fill="${SNOW}" d="M44,44 L50.2,52 L47,50.5 L44,53.5 L41,50.5 L37.6,52 Z"/>
<path fill="url(#nearRange)" d="M0,84 L20,74 L36,82 L56,70 L76,82 L92,75 L108,80 L108,108 L0,108 Z"/>`;

function svg(body, viewBox = `0 0 ${GRID} ${GRID}`)
{
    return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="${viewBox}">${body}</svg>`);
}

// The tile layers are fully opaque, so dropping alpha loses nothing; App Store Connect rejects app icons that carry an alpha channel.
function opaque(body, viewBox)
{
    return sharp(svg(body, viewBox)).removeAlpha().png();
}

async function main()
{
    const out = process.argv[2] ?? path.join(__dirname, '..', 'assets');
    await opaque(background + dumbbell(GRAPHITE), VISIBLE_BOX).toFile(path.join(out, 'icon.png'));
    await opaque(background).toFile(path.join(out, 'adaptive-background.png'));
    await sharp(svg(dumbbell(GRAPHITE))).png().toFile(path.join(out, 'adaptive-icon.png'));
    // Android 12+ masks the splash icon to a centred circle a third of the canvas in radius, the same budget as the adaptive safe zone, so the splash reuses the uncropped foreground.
    await sharp(svg(dumbbell(GRAPHITE))).png().toFile(path.join(out, 'splash-icon.png'));
    await sharp(svg(dumbbell(DARK_SPLASH_MARK))).png().toFile(path.join(out, 'splash-icon-dark.png'));
    // Android 13 themed icons use only this layer's alpha, so the colour does not matter; white keeps it visible when previewed.
    await sharp(svg(dumbbell('#FFFFFF'))).png().toFile(path.join(out, 'monochrome-icon.png'));
}

main().catch((error) =>
{
    console.error(error);
    process.exit(1);
});
