# Branding

Grout is a MosaicShell companion, so it uses MosaicShell's mark and tagline unchanged. The popup has its own colours, below. MosaicShell's repository is the source of truth (`.github/res/`); `assets/branding/` here is a copy.

Tagline: _Your desktop, composed._

## The mark

Four flat tiles around a dark diamond, on a transparent background. The name Grout is the material that
fills the gaps between tiles, which is what this extension does for the media session.

Files in `assets/branding/`, all copied byte for byte from MosaicShell:

| File                                              | Use                                                    |
| ------------------------------------------------- | ------------------------------------------------------ |
| `mosaicshell-master-1500.png`                     | The master artwork, for store promo images and banners |
| `compact-32/64/128/256/512.png`                   | The full-colour mark at each size                      |
| `micro-16.png`, `micro-24.png`                    | Hand-tuned small sizes for toolbars and lists          |
| `monochrome-dark-*.png`, `monochrome-white-*.png` | One-colour versions for light and dark surfaces        |
| `favicon.ico`                                     | A site or documentation favicon                        |

The extension's own icons are in `extension/icons/`: 16 and 32 are the brand's `micro-16` and `compact-32`, and 48 is
the brand's `compact-128` scaled down, because the brand has no 48.

The 128 icon is the exception. The Chrome Web Store and Edge Add-ons ask for artwork no bigger than 96 x 96 with 16
pixels of transparent padding on every side, and the brand's own 128 fills nearly the whole canvas. So
`icon-128.png` is the master artwork scaled to 96 pixels on its longer side and centred on a transparent 128 x 128
canvas, made by `uv run scripts/make-icon-128.py`. It is the same mark, not recoloured, and a test measures the
padding. Use this file for the store listing's icon too.

## Palette

The popup's colours. They come from MosaicShell's first mark, not from the one above, whose own colours are only in the
artwork. The same seven values are in `assets/branding/palette.json`.

| Name   | Hex       |
| ------ | --------- |
| Sky    | `#67B8E7` |
| Indigo | `#5B62E6` |
| Violet | `#9D14E6` |
| Green  | `#5BE077` |
| Olive  | `#BBB555` |
| Amber  | `#B48331` |
| Night  | `#0E0231` |

Use Night for text and dark backgrounds, and the other six for accents. Do not recolour the mark.

One colour is not in the palette: `--attention` in `src/popup/popup.css`, for a status that needs the person to act.
MosaicShell's Settings use the same one, because the two are read side by side while pairing. Amber is too muted for it.
