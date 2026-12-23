"""기준금리(한국은행 ECOS)와 아파트 전세가율(한국부동산원 R-ONE)을 받아 data/rates.json에 저장한다.

한쪽이 실패하면 그 항목은 기존 값을 유지하고, 종료 코드 1로 실패를 알린다.
인증키는 환경변수 ECOS_KEY, RONE_KEY로만 받으며 로그에 출력하지 않는다.
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "data" / "rates.json"
KST = timezone(timedelta(hours=9))


def get_json(url, tries=4):
    for i in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=20) as r:
                return json.load(r)
        except (OSError, ValueError) as e:
            if i == tries - 1:
                # URL에 인증키가 들어 있으므로 예외 종류만 남긴다
                raise RuntimeError(f"접속 실패 ({type(e).__name__})") from None
            time.sleep(3 * 2**i)


def fetch_base(key, today):
    """가장 최근 기준금리와 그 금리가 시작된 날."""
    days = 9 if key == "sample" else 400  # sample 키는 10건까지만 조회된다
    start = (today - timedelta(days=days)).strftime("%Y%m%d")
    k = urllib.parse.quote(key, safe="")
    d = get_json(f"https://ecos.bok.or.kr/api/StatisticSearch/{k}/json/kr/1/{days + 1}"
                 f"/722Y001/D/{start}/{today:%Y%m%d}/0101000")
    if "StatisticSearch" not in d:
        raise RuntimeError(f"한국은행 응답 오류 {d.get('RESULT', {}).get('CODE')}")
    rows = sorted((r["TIME"], float(r["DATA_VALUE"])) for r in d["StatisticSearch"]["row"])
    asof, rate = rows[-1]
    if not 0 < rate < 20:
        raise RuntimeError(f"기준금리 값이 범위를 벗어남: {rate}")
    since = None  # 조회 기간 안에 변경이 없으면 시작일을 알 수 없다
    for (_, prev), (day, _) in zip(rows[-2::-1], rows[:0:-1]):
        if prev != rate:
            since = day
            break
    iso = lambda s: s and f"{s[:4]}-{s[4:6]}-{s[6:]}"
    return {"rate": rate, "since": iso(since), "asof": iso(asof)}


def fetch_jeonse(key, today):
    """가장 최근 달의 시도별 아파트 매매가격 대비 전세가격 비율."""
    y, m = today.year, today.month
    for _ in range(6):
        q = {"Type": "json", "STATBL_ID": "A_2024_00072", "DTACYCLE_CD": "MM",
             "WRTTIME_IDTFR_ID": f"{y}{m:02d}", "pIndex": 1, "pSize": 1000}
        if key != "sample":
            q["KEY"] = key
        d = get_json("https://www.reb.or.kr/r-one/openapi/SttsApiTblData.do?" + urllib.parse.urlencode(q))
        if "SttsApiTblData" in d:
            ratio = {}
            for r in d["SttsApiTblData"][1]["row"]:
                name, v = r.get("CLS_FULLNM") or r["CLS_NM"], r["DTA_VAL"]
                # 권역·시군구와 "5대광역시", "8개도" 같은 묶음은 제외
                if ">" in name or name[0].isdigit() or v is None:
                    continue
                if not 10 < float(v) < 120:
                    raise RuntimeError(f"전세가율 값이 범위를 벗어남: {name} {v}")
                ratio[name] = round(float(v), 2)
            if "전국" not in ratio or (key != "sample" and len(ratio) < 10):
                raise RuntimeError(f"전세가율 지역 수가 부족함: {len(ratio)}")
            return {"month": f"{y}-{m:02d}", "ratio": ratio}
        code = d.get("RESULT", {}).get("CODE")
        if code != "INFO-200":  # INFO-200: 아직 발표되지 않은 달
            raise RuntimeError(f"부동산원 응답 오류 {code}")
        y, m = (y - 1, 12) if m == 1 else (y, m - 1)
    raise RuntimeError("최근 6개월 전세가율 자료가 없음")


def main():
    data = json.loads(OUT.read_text(encoding="utf-8"))
    today = datetime.now(KST).date()
    failed = False
    for name, env, fn in (("base", "ECOS_KEY", fetch_base), ("jeonse", "RONE_KEY", fetch_jeonse)):
        try:
            key = os.environ.get(env, "").strip()
            if not key:
                raise RuntimeError(f"{env}가 등록되지 않음")
            data[name] = fn(key, today)
            print(name, "갱신:", json.dumps(data[name], ensure_ascii=False))
        except (RuntimeError, KeyError, IndexError, TypeError, ValueError) as e:
            failed = True
            print(f"::error::{name} 갱신 실패, 기존 값 유지: {type(e).__name__} {e}")
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
