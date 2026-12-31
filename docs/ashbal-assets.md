# Al-Bouti Mosque Youth Course brand assets

The review drafts use the user-supplied `wartaq-svg-assets.zip` and the reference design boards. The web kit's 18 SVG files are byte-identical to the standalone archive; its application code and raster boards were not imported. These assets were supplied for this project; their independent licensing or final trademark approval has not been established.

## Selected

`public/brand/ashbal/` contains the arch, pattern tile, Quran book, corner ornament and hero illustration. [Site profiles](masjid-customization.md) supply the marks and icons. Al-Bouti displays the supplied gold crescent, arch and Arabic calligraphy on an ivory seal in both themes. The course name stays separate so it can switch between full and compact labels. The original JPEG is archived at `sites/al-bouti/original.jpg` and excluded from the web bundle. The 512px seal frames a 1280px square starting at (106, 310) in the original, with a gold rim.

The scoped tokens in `src/brand/index.css` use ivory for light surfaces, olive for text and navigation, and gold for accents. The dark theme uses warm charcoal with pale gold for primary actions. Attendance marks retain their separate status colors.

The Apple touch and PWA icons use the seal in `512.png`. The maskable icon leaves room for cropping. Browser tabs use the simplified arch and crescents in `compact.svg` so fine lettering does not blur at 16px. Regenerate the derived files with `node scripts/render-pwa-icons.mjs al-bouti` and Playwright Chromium.

## Type

IBM Plex Sans Latin and IBM Plex Sans Arabic WOFF2 subsets were downloaded from Google Fonts' `fonts.gstatic.com` CSS distribution, derived from the [IBM Plex project](https://github.com/IBM/plex). The site serves the fonts locally with their [SIL Open Font License 1.1](../public/brand/ashbal/FONT-LICENSE.txt). Arabic includes regular, semibold and bold. Latin uses the variable 400–700 subset. Uncovered characters fall back to system sans-serif.
