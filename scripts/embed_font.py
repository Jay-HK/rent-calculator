"""계산기 화면에 쓰인 글자만 추린 글꼴을 HTML 안에 넣는다. 화면 문구를 바꾼 뒤 다시 실행한다.

준비: pip install fonttools brotli, npm pack pretendard 후 압축 해제
사용: python3 scripts/embed_font.py <pretendard 폴더>/dist/web/static/woff2
"""
import base64
import io
import json
import re
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
HTML = ROOT / "전월세계산기.html"
FAMILY = "Calc Sans"  # Pretendard는 예약된 글꼴 이름이라 수정본에는 다른 이름을 쓴다

html = HTML.read_text(encoding="utf-8")
body = re.sub(r'<style id="font">.*?</style>', "", html, flags=re.S)
regions = json.dumps(json.loads((ROOT / "data" / "rates.json").read_text(encoding="utf-8")), ensure_ascii=False)
chars = {c for c in body + regions if ord(c) > 126} | {chr(c) for c in range(32, 127)}

css = []
for weight, name in ((400, "Regular"), (600, "SemiBold"), (700, "Bold")):
    font = TTFont(Path(sys.argv[1]) / f"Pretendard-{name}.woff2")
    opt = subset.Options(layout_features=["kern", "tnum", "ccmp"], name_IDs=[0, 1, 2, 4, 6, 13, 14], hinting=False)
    sub = subset.Subsetter(opt)
    sub.populate(text="".join(chars))
    sub.subset(font)
    for r in font["name"].names:
        if r.nameID in (1, 4, 6):
            r.string = FAMILY.replace(" ", "") if r.nameID == 6 else FAMILY
    font.flavor = "woff2"
    buf = io.BytesIO()
    font.save(buf)
    b64 = base64.b64encode(buf.getvalue()).decode()
    css.append(f'@font-face{{font-family:"{FAMILY}";font-weight:{weight};font-display:swap;'
               f"src:url(data:font/woff2;base64,{b64}) format('woff2')}}")
note = ("/* 글꼴: Pretendard 일부 글자 (Copyright (c) 2021, Kil Hyung-jin), SIL Open Font License 1.1, "
        "https://openfontlicense.org. scripts/embed_font.py로 생성 */")
style = f'<style id="font">{note}\n' + "\n".join(css) + "\n</style>"
assert html.count('<style id="font">') == 1
HTML.write_text(re.sub(r'<style id="font">.*?</style>', lambda _: style, html, flags=re.S), encoding="utf-8")
print("글자", len(chars), "개, 글꼴", len(style) // 1024, "KB")
