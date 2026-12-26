# Al-Bouti Mosque Youth Course brand assets

The review drafts use the user-supplied `wartaq-svg-assets.zip` and the reference design boards. The web kit's 18 SVG files are byte-identical to the standalone archive; its application code and raster boards were not imported. These assets were supplied for this project; their independent licensing or final trademark approval has not been established.

## Selected

`public/brand/ashbal/` contains the arch, pattern tile, Quran book, corner ornament and hero illustration. [Site profiles](masjid-customization.md) supply the marks and icons. The course name is rendered as text alongside the supplied Al Bouty mosque calligraphy. The calligraphy PNG variants use dark olive and gold on light surfaces and white and gold on dark surfaces. The same calligraphy is used on its own for compact workspace navigation and the app icon.

The scoped tokens in `src/brand/index.css` use ivory for light surfaces, olive for text and navigation, and gold for accents. The dark theme uses warm charcoal with pale gold for primary actions. Attendance marks retain their separate status colors.

The favicon, Apple touch icon and PWA icons use the white-and-gold mark on dark olive. Regenerate them with `node scripts/render-pwa-icons.mjs al-bouti` using the checked-in mark and Playwright Chromium. The maskable icon leaves space for circular cropping.

## Type

IBM Plex Sans Latin and IBM Plex Sans Arabic WOFF2 subsets were downloaded from Google Fonts' `fonts.gstatic.com` CSS distribution, derived from the [IBM Plex project](https://github.com/IBM/plex). The site serves the fonts locally with their [SIL Open Font License 1.1](../public/brand/ashbal/FONT-LICENSE.txt). Arabic includes regular, semibold and bold. Latin uses the variable 400–700 subset. Uncovered characters fall back to system sans-serif.
