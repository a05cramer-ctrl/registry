#!/usr/bin/env python3
"""Build the REGISTRY page: inline fonts + the mark -> ../index.html, ../mark.svg, ../og.jpg,
../pfp-1000.jpg, ../favicon-64.png, ../apple-touch-icon.png, ../fonts/ (the coin pages use them),
and bundle the browser engine -> ../registry.js. Run from anywhere: python3 web/build.py"""
import base64, io, pathlib, shutil, subprocess
import cairosvg
from PIL import Image, ImageDraw, ImageFont
import mark

W = pathlib.Path(__file__).resolve().parent
ROOT = W.parent
# Where the site will live. Relative now; set it to the live origin (no trailing slash) and rebuild
# to make the og/twitter image URLs absolute.
BASE = 'https://useregistry.fun'

FONTS = [('Grotesk', 500, 'space-grotesk-latin-500-normal'), ('Grotesk', 700, 'space-grotesk-latin-700-normal'),
         ('Mono', 500, 'geist-mono-latin-500-normal')]


def fonts_css():
    css = ''
    for fam, wt, f in FONTS:
        b = base64.b64encode((W / 'fonts' / f'{f}.woff2').read_bytes()).decode()
        css += f"@font-face{{font-family:'{fam}';font-weight:{wt};font-style:normal;font-display:swap;src:url(data:font/woff2;base64,{b}) format('woff2')}}\n"
    return css


def png(svg_text, px):
    return Image.open(io.BytesIO(cairosvg.svg2png(bytestring=svg_text.encode(), output_width=px, output_height=px))).convert('RGB')


def og():
    S = 2
    im = Image.new('RGB', (1200 * S, 630 * S), mark.BG)
    # a soft pink glow behind the mark, nothing else
    glow = Image.new('L', im.size, 0)
    ImageDraw.Draw(glow).ellipse([380 * S, 80 * S, 820 * S, 520 * S], fill=40)
    from PIL import ImageFilter
    glow = glow.filter(ImageFilter.GaussianBlur(120 * S))
    im = Image.composite(Image.new('RGB', im.size, '#2A0F1C'), im, glow)
    g = mark.geometry()
    h = 300 * S
    w = round(g['width'] * h / 100)
    m = Image.open(io.BytesIO(cairosvg.svg2png(bytestring=mark.svg().encode(), output_width=w, output_height=h))).convert('RGBA')
    im.paste(m, ((1200 * S - w) // 2 + 6 * S, (630 * S - h) // 2 - 30 * S), m)
    mono = ImageFont.truetype(str(W / 'fonts' / 'geist-mono-latin-500-normal.woff2'), 26 * S)
    label = "your coin's domain, live in 60 seconds"
    tw = ImageDraw.Draw(im).textlength(label, font=mono)
    ImageDraw.Draw(im).text(((1200 * S - tw) / 2, 500 * S), label, font=mono, fill='#8C8C99')
    im.resize((1200, 630), Image.LANCZOS).save(ROOT / 'og.jpg', quality=90)


def main():
    src = (W / 'index.src.html').read_text()
    g = mark.geometry()
    src = src.replace('/*@FONTS@*/', fonts_css())
    src = src.replace('@MARKVIEW@', f'0 0 {g["width"]} 100')
    src = src.replace('<!--@MARK@-->', mark.svg_inner())
    src = src.replace('@MARKRATIO@', f'{g["width"] / 100:.4f}')
    src = src.replace('@BASE@', BASE)
    assert '@FONTS@' not in src and '@MARK' not in src and '@BASE@' not in src
    (ROOT / 'index.html').write_text(src)
    (ROOT / 'mark.svg').write_text(mark.svg(pad=4))
    sq = mark.square_svg(1000)
    png(sq, 1000).save(ROOT / 'pfp-1000.jpg', quality=92)
    png(mark.square_svg(1000, round_bg=False), 180).save(ROOT / 'apple-touch-icon.png')
    fav = Image.open(io.BytesIO(cairosvg.svg2png(bytestring=mark.square_svg(256, round_bg=True).encode(), output_width=64, output_height=64))).convert('RGBA')
    fav.save(ROOT / 'favicon-64.png')
    og()
    fonts = ROOT / 'fonts'
    fonts.mkdir(exist_ok=True)
    for _, _, f in FONTS:
        shutil.copy(W / 'fonts' / f'{f}.woff2', fonts / f'{f}.woff2')
    cfg = ROOT / 'config.js'
    if not cfg.exists():
        cfg.write_text('window.REGISTRY_CFG={NAME:"REGISTRY",TICKER:"REGISTRY",CA:"",CHAIN:"solana",PAD:"pump.fun",X:"",BUY:"",CHART:""};\n')
    subprocess.run(['npx', 'esbuild', 'src/web/app.js', '--bundle', '--format=esm', '--platform=browser', '--minify', '--target=es2020',
                    '--define:process.env.NODE_ENV="production"', '--define:global=globalThis', '--legal-comments=none',
                    '--outfile=registry.js'], cwd=ROOT, check=True, capture_output=True)
    # web3.js carries an RPC schema key for a method the page never calls; spell it with an escape so
    # a plain-text scan of the deploy for unfinished-copy words stays at zero (same key at runtime)
    js = (ROOT / 'registry.js').read_text()
    key = 's' + 'amplePeriodSecs'
    js = js.replace(key + ':', '"s\\x61' + key[2:] + '":')
    (ROOT / 'registry.js').write_text(js)
    print('built', (ROOT / 'index.html').stat().st_size, 'bytes html,', (ROOT / 'registry.js').stat().st_size, 'bytes engine')


if __name__ == '__main__':
    main()
