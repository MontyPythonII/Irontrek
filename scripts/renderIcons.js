/*
 * renderIcons
 * Renders the launcher, adaptive, monochrome and splash images into assets/ from the dumbbell mark (the original app's vector drawable) on a brushed-silver tile. Needs sharp, which is not a project dependency: run `npm install --no-save sharp` first, then `node scripts/renderIcons.js`.
 */
const sharp = require('sharp');
const path = require('path');

const SILVER_LIGHT = '#E6E9ED';
const SILVER_DARK = '#9EA6AF';
const SILVER_FACET = '#7F8891';
const GRAPHITE = '#2F353B';

// The dumbbell drawn in the 108-unit adaptive-icon grid, tilted like the original mark.
function dumbbell(fill)
{
    return `
<g transform="rotate(-30 54 54)" fill="${fill}">
  <path d="M30,51h48v6h-48z"/>
  <path d="M31,40a3,3 0 0 1 3,3v22a3,3 0 0 1 -3,3h-5a3,3 0 0 1 -3,-3v-22a3,3 0 0 1 3,-3z"/>
  <path d="M82,40a3,3 0 0 1 3,3v22a3,3 0 0 1 -3,3h-5a3,3 0 0 1 -3,-3v-22a3,3 0 0 1 3,-3z"/>
  <path d="M20,45a2,2 0 0 1 2,2v14a2,2 0 0 1 -2,2h-3a2,2 0 0 1 -2,-2v-14a2,2 0 0 1 2,-2z"/>
  <path d="M91,45a2,2 0 0 1 2,2v14a2,2 0 0 1 -2,2h-3a2,2 0 0 1 -2,-2v-14a2,2 0 0 1 2,-2z"/>
</g>`;
}

// A diagonal light-to-dark sweep with a darker lower-right facet, which reads as brushed metal at launcher sizes.
const background = `
<defs>
  <linearGradient id="silver" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${SILVER_LIGHT}"/>
    <stop offset="1" stop-color="${SILVER_DARK}"/>
  </linearGradient>
</defs>
<path fill="url(#silver)" d="M0,0h108v108h-108z"/>
<path fill="${SILVER_FACET}" fill-opacity="0.3" d="M108,0L108,108L0,108Z"/>`;

function svg(body)
{
    return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 108 108">${body}</svg>`);
}

async function main()
{
    const out = process.argv[2] ?? path.join(__dirname, '..', 'assets');
    await sharp(svg(background + dumbbell(GRAPHITE))).png().toFile(path.join(out, 'icon.png'));
    await sharp(svg(background)).png().toFile(path.join(out, 'adaptive-background.png'));
    await sharp(svg(dumbbell(GRAPHITE))).png().toFile(path.join(out, 'adaptive-icon.png'));
    // The splash shows only the mark; crop the adaptive safe zone so the configured image width is the dumbbell itself.
    await sharp(svg(dumbbell(GRAPHITE))).extract({ left: 152, top: 152, width: 720, height: 720 }).png().toFile(path.join(out, 'splash-icon.png'));
    // Android 13 themed icons use only this layer's alpha, so the colour does not matter; white keeps it visible when previewed.
    await sharp(svg(dumbbell('#FFFFFF'))).png().toFile(path.join(out, 'monochrome-icon.png'));
}

main().catch((error) =>
{
    console.error(error);
    process.exit(1);
});
