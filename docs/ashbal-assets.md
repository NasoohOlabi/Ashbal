# Ashbal brand assets

The review drafts use the user-supplied `wartaq-svg-assets.zip` and the reference design boards. The web kit's 18 SVG files are byte-identical to the standalone archive; its application code and raster boards were not imported. These assets were supplied for this project; their independent licensing or final trademark approval has not been established.

## Selected

`public/brand/ashbal/` contains the supplied arch, pattern tile, Quran book, corner ornament, and hero illustration. They were inspected for scripts, event handlers, external references, and embedded content before inclusion. The wordmark uses **أشبال** alone. The source kit's logo and wordmark are historical assets and are excluded from the site.

The scoped tokens in `src/brand/index.css` preserve the supplied deep teal, teal, turquoise, sky, cloud and sand palette, with 8px spacing and 12/18px radii. Dark teal is the main text color; white on teal can be used for primary controls. Draft controls should be at least 44px and use logical properties for both directions. Decorative assets should be hidden from assistive technology.

The same foundation scopes `.ashbal-site`. The favicon and home-screen icons show **أشبال** on deep teal. The PNGs use the locally licensed Plex font. The SVG favicon uses system Arabic font fallbacks.

## Type

IBM Plex Sans Latin and IBM Plex Sans Arabic WOFF2 subsets were downloaded from Google Fonts' `fonts.gstatic.com` CSS distribution, derived from the [IBM Plex project](https://github.com/IBM/plex). The site serves the fonts locally with their [SIL Open Font License 1.1](../public/brand/ashbal/FONT-LICENSE.txt). Arabic includes regular, semibold and bold. Latin uses the variable 400–700 subset. Uncovered characters fall back to system sans-serif.
