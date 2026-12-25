"""기준금리(한국은행 ECOS)와 주택유형별 전세가율(한국부동산원 R-ONE)을 받아 data/rates.json에 저장한다.

한쪽이 실패하면 그 항목은 기존 값을 유지하고, 종료 코드 1로 실패를 알린다.
인증키는 환경변수 ECOS_KEY, RONE_KEY로만 받으며 로그에 출력하지 않는다.
"""
import http.client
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
RONE = "https://www.reb.or.kr/r-one/openapi/"
# 전국주택가격동향조사 > 월간동향 > 유형별 "평균 매매가격 대비 전세가격" 통계표
TABLES = {"아파트": "A_2024_00072", "연립다세대": "A_2024_00107",
          "단독주택": "A_2024_00140"}


def get_json(url, tries=4):
    for i in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=20) as r:
                d = json.load(r)
            if not isinstance(d, dict):
                raise ValueError("예상하지 못한 응답 형식")
            return d
        except (OSError, ValueError, http.client.HTTPException) as e:
            if i == tries - 1:
                # URL에 인증키가 들어 있으므로 예외 종류만 남긴다
                raise RuntimeError(f"접속 실패 ({type(e).__name__})") from None
            time.sleep(3 * 2**i)


def fetch_base(key, today):
    """가장 최근 기준금리와 그 금리가 시작된 날."""
    days = 400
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


def fetch_jeonse(key, today, table):
    """가장 최근 달의 전국·시도별 평균 매매가격 대비 전세가격 비율."""
    y, m = today.year, today.month
    for _ in range(6):
        q = {"KEY": key, "Type": "json", "STATBL_ID": table, "DTACYCLE_CD": "MM",
             "WRTTIME_IDTFR_ID": f"{y}{m:02d}", "pIndex": 1, "pSize": 1000}
        d = get_json(RONE + "SttsApiTblData.do?" + urllib.parse.urlencode(q))
        if "SttsApiTblData" in d:
            ratio = {}
            for r in d["SttsApiTblData"][1]["row"]:
                name, v = r.get("CLS_FULLNM") or r["CLS_NM"], r["DTA_VAL"]
                # 권역·시군구와 "수도권", "5대광역시", "8개도" 같은 묶음은 제외
                if ">" in name or name.endswith("권") or name[0].isdigit() or v is None:
                    continue
                if not 10 < float(v) < 120:
                    raise RuntimeError(f"전세가율 값이 범위를 벗어남: {name} {v}")
                ratio[name] = round(float(v), 2)
            if "전국" not in ratio or len(ratio) < 10:
                raise RuntimeError(f"전세가율 지역 수가 부족함: {len(ratio)}")
            return {"month": f"{y}-{m:02d}", "table": table, "ratio": ratio}
        code = d.get("RESULT", {}).get("CODE")
        if code != "INFO-200":  # INFO-200: 아직 발표되지 않은 달
            raise RuntimeError(f"부동산원 응답 오류 {code}")
        y, m = (y - 1, 12) if m == 1 else (y, m - 1)
    raise RuntimeError("최근 6개월 전세가율 자료가 없음")


def print_table_names(key):
    """어떤 통계표를 쓰는지 실행 기록에 남긴다. 실패해도 수집에는 영향이 없다."""
    try:
        q = urllib.parse.urlencode({"KEY": key, "Type": "json", "pIndex": 1, "pSize": 1000})
        rows = get_json(RONE + "SttsApiTbl.do?" + q, tries=2)["SttsApiTbl"][1]["row"]
        names = {r["STATBL_ID"]: r["STATBL_NM"] for r in rows}
        for kind, table in TABLES.items():
            print("통계표", kind, table, names.get(table))
    except (RuntimeError, KeyError, IndexError, TypeError) as e:
        print("통계표 이름 확인 생략:", type(e).__name__)


def main():
    data = json.loads(OUT.read_text(encoding="utf-8"))
    today = datetime.now(KST).date()
    ecos, rone = (os.environ.get(k, "").strip() for k in ("ECOS_KEY", "RONE_KEY"))
    jobs = [("기준금리", ecos, data, "base", lambda: fetch_base(ecos, today))]
    for kind, table in TABLES.items():
        jobs.append((f"전세가율 {kind}", rone, data["jeonse"], kind,
                     lambda table=table: fetch_jeonse(rone, today, table)))
    failed = False
    for name, key, box, field, fn in jobs:
        try:
            if not key:
                raise RuntimeError("인증키가 등록되지 않음")
            box[field] = fn()
            print(name, "갱신:", json.dumps(box[field], ensure_ascii=False))
        except Exception as e:  # 한 항목이 어떤 이유로 실패해도 나머지는 저장한다
            failed = True
            # 직접 만든 안내문만 출력한다. 다른 예외 문구에는 인증키가 든 주소가 섞일 수 있다
            reason = e if isinstance(e, RuntimeError) else type(e).__name__
            print(f"::error::{name} 갱신 실패, 기존 값 유지: {reason}")
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if rone:
        print_table_names(rone)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
