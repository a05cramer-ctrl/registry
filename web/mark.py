"""The REGISTRY mark: a bold white "R" (Space Grotesk Bold, as an outline path so it renders the
same everywhere) and a hot-pink dot, "R." like the end of a domain. One source for mark.svg, the
inline nav/intro mark, the favicon, pfp-1000.jpg and og.jpg."""
import pathlib
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.boundsPen import BoundsPen

W = pathlib.Path(__file__).resolve().parent
PINK = '#FF3D8B'
BG = '#07070A'
FONT = W / 'fonts' / 'space-grotesk-latin-700-normal.woff2'


def r_glyph():
    """(path d in font units, y-up), advance, bounds, unitsPerEm"""
    f = TTFont(str(FONT))
    gs = f.getGlyphSet()
    name = f.getBestCmap()[ord('R')]
    pen = SVGPathPen(gs)
    gs[name].draw(pen)
    bp = BoundsPen(gs)
    gs[name].draw(bp)
    return pen.getCommands(), gs[name].width, bp.bounds, f['head'].unitsPerEm


def geometry():
    """The mark in a 100-unit-high box: R cap height = 100, dot after it on the baseline.
    -> dict(width, height, r_transform, path, dot=(cx, cy, r))"""
    d, adv, (x0, y0, x1, y1), upm = r_glyph()
    cap = y1 - y0
    s = 100 / cap
    rw = (x1 - x0) * s
    dot_r = 13.3  # same ratio as pfp/C.svg (62 / 467 cap)
    gap = 5.5
    cx = rw + gap + dot_r
    return {
        'width': round(cx + dot_r, 2),
        'height': 100,
        'transform': f'matrix({s:.6f} 0 0 {-s:.6f} {-x0 * s:.3f} {y1 * s:.3f})',
        'path': d,
        'r_width': rw,
        'dot': (round(cx, 2), round(100 - dot_r, 2), dot_r),
    }


def svg_inner(white='#FFFFFF', pink=PINK, ids=False):
    g = geometry()
    cx, cy, r = g['dot']
    a = ' id="mr"' if ids else ''
    b = ' id="md"' if ids else ''
    return f'<path{a} transform="{g["transform"]}" d="{g["path"]}" fill="{white}"/><circle{b} cx="{cx}" cy="{cy}" r="{r}" fill="{pink}"/>'


def svg(pad=0, bg=None, size=None):
    g = geometry()
    w, h = g['width'] + 2 * pad, g['height'] + 2 * pad
    attrs = f' width="{size[0]}" height="{size[1]}"' if size else ''
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{-pad} {-pad} {w:.2f} {h:.2f}"{attrs}>']
    if bg:
        out.append(f'<rect x="{-pad}" y="{-pad}" width="{w:.2f}" height="{h:.2f}" fill="{bg}"/>')
    out.append(svg_inner())
    out.append('</svg>')
    return ''.join(out)


def square_svg(px=1000, round_bg=False):
    """The PFP: the mark centred on the near-black radial ground, like pfp/C.svg."""
    g = geometry()
    scale = 0.467 * px / 100  # cap height 46.7% of the square (C.svg: 467 / 1000)
    w = g['width'] * scale
    ox = (px - w) / 2
    oy = (px - 100 * scale) / 2 + 0.02 * px
    rx = f' rx="{px * 0.22:.0f}"' if round_bg else ''
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {px} {px}" width="{px}" height="{px}">'
            f'<defs><radialGradient id="g" cx="50%" cy="45%" r="70%"><stop offset="0" stop-color="#17171C"/><stop offset="1" stop-color="{BG}"/></radialGradient></defs>'
            f'<rect width="{px}" height="{px}" fill="url(#g)"{rx}/>'
            f'<g transform="translate({ox:.2f} {oy:.2f}) scale({scale:.5f})">{svg_inner()}</g></svg>')
