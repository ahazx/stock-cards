#!/usr/bin/env python3
"""Build the local stock-card dataset from public web endpoints.

Only Python's standard library is required. Source data is cached per stock so
an interrupted full update can resume without starting from zero.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import gzip
import json
import math
import random
import re
import threading
import time
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".cache"
DATA = ROOT / "data"
TODAY = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()
PRINT_LOCK = threading.Lock()

SINA_LIST = (
    "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/"
    "Market_Center.getHQNodeData?page={page}&num=100&sort=symbol&asc=1&node=hs_a&symbol="
)
COMPANY_URL = (
    "https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/"
    "PageAjax?code={market}{code}"
)
CORE_URL = (
    "https://emweb.securities.eastmoney.com/PC_HSF10/CoreConception/"
    "PageAjax?code={market}{code}"
)
SINA_KLINE_URL = (
    "https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?"
    "symbol={symbol}&scale=240&ma=no&datalen=32"
)
TX_KLINE_URL = (
    "https://web.ifzq.gtimg.cn/appstock/app/kline/kline?"
    "param={symbol},day,,,32"
)
THS_URL = "https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool"
THS_FIELDS = (
    "199112,10,48,9001,9002,9003,9004,133970,133971,330323,330324,"
    "330325,330329,330333,330334,1968584,3475914,3541450,461252"
)
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
    ),
    "Referer": "https://quote.eastmoney.com/",
}

THEME_NOISE = {
    "融资融券", "沪股通", "深股通", "港股通", "陆股通", "大盘股", "中盘股", "小盘股",
    "权重股", "趋势股", "近期新高", "百日新高", "近期新低", "昨日成交前十",
    "基金增仓", "基金减仓", "券商金股", "股东户数减少", "股东户数增加", "机构重仓",
    "大盘成长", "大盘价值", "中盘成长", "中盘价值", "小盘成长", "小盘价值",
    "MSCI中国", "富时罗素", "标准普尔", "中证500", "上证180", "上证50", "深证100",
    "创业板综", "创业板指的", "科创板做市股", "北交所做市股", "破净股", "低价股",
    "高价股", "昨日涨停", "昨日连板", "昨日触板", "次新股", "壳资源", "ST股",
}


def fetch_bytes(url: str, referer: str | None = None, attempts: int = 4) -> bytes:
    headers = dict(HEADERS)
    if referer:
        headers["Referer"] = referer
    last_error: Exception | None = None
    for attempt in range(attempts):
        try:
            request = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(request, timeout=30) as response:
                raw = response.read()
                if response.headers.get("Content-Encoding") == "gzip" or raw[:2] == b"\x1f\x8b":
                    raw = gzip.decompress(raw)
                return raw
        except Exception as exc:  # Network errors differ by platform.
            last_error = exc
            if attempt + 1 < attempts:
                time.sleep(0.35 * (2**attempt) + random.random() * 0.2)
    raise RuntimeError(f"request failed: {url}: {last_error}")


def fetch_json(url: str, referer: str | None = None, encoding: str = "utf-8-sig"):
    raw = fetch_bytes(url, referer)
    return json.loads(raw.decode(encoding, errors="replace"))


def cached_json(path: Path, url: str, max_age_hours: float, referer: str | None = None):
    if path.exists() and time.time() - path.stat().st_mtime < max_age_hours * 3600:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            pass
    result = fetch_json(url, referer)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    temp.replace(path)
    return result


def clean_text(value) -> str:
    if not value:
        return ""
    return re.sub(r"\s+", " ", str(value)).strip()


def truncate(value: str, length: int) -> str:
    value = clean_text(value)
    return value if len(value) <= length else value[: length - 1].rstrip("，；;。") + "…"


def market_prefix(symbol: str) -> str:
    if symbol.startswith("sh"):
        return "SH"
    if symbol.startswith("sz"):
        return "SZ"
    return "BJ"


def get_stock_list() -> list[dict]:
    stocks: list[dict] = []
    for page in range(1, 100):
        payload = fetch_json(SINA_LIST.format(page=page), encoding="gb18030")
        if not payload:
            break
        stocks.extend(payload)
        print(f"股票名单：第 {page} 页，累计 {len(stocks)} 只", flush=True)
        if len(payload) < 100:
            break
    unique = {item["code"]: item for item in stocks}
    return list(unique.values())


def get_company_and_core(stock: dict) -> dict:
    code = stock["code"]
    prefix = market_prefix(stock["symbol"])
    company = cached_json(
        CACHE / "company" / f"{code}.json",
        COMPANY_URL.format(market=prefix, code=code),
        max_age_hours=20,
    )
    core = cached_json(
        CACHE / "core" / f"{code}.json",
        CORE_URL.format(market=prefix, code=code),
        max_age_hours=20,
    )
    return {"code": code, "company": company, "core": core}


def get_kline(stock: dict) -> dict:
    code = stock["code"]
    payload = cached_json(
        CACHE / "kline" / f"{code}.json",
        SINA_KLINE_URL.format(symbol=stock["symbol"]),
        max_age_hours=4,
    )
    rows = []
    if isinstance(payload, list):
        # Sina returns objects: {day, open, high, low, close, volume}.
        rows = [
            [item.get("day"), item.get("open"), item.get("close"),
             item.get("high"), item.get("low"), item.get("volume")]
            for item in payload
            if isinstance(item, dict)
        ]
    else:
        # Legacy cache from the Tencent endpoint, kept for resume compatibility.
        node = payload.get("data", {}).get(stock["symbol"], {})
        rows = node.get("qfqday") or node.get("day") or []

    def is_fresh(candidate) -> bool:
        if len(candidate) < 6:
            return False
        try:
            last = dt.date.fromisoformat(str(candidate[-1][0])[:10])
            return (TODAY - last).days <= 10
        except (ValueError, TypeError, IndexError):
            return False

    if not is_fresh(rows):
        # A few Beijing symbols are stale or empty on Sina; try Tencent as backup.
        try:
            alternate = fetch_json(TX_KLINE_URL.format(symbol=stock["symbol"]))
            alt_node = alternate.get("data", {}).get(stock["symbol"], {})
            alt_rows = alt_node.get("day") or alt_node.get("qfqday") or []
            if is_fresh(alt_rows):
                rows = alt_rows
        except Exception:
            pass
    if not is_fresh(rows):
        rows = []
    closes, volumes, dates = [], [], []
    for row in rows:
        try:
            dates.append(row[0])
            closes.append(float(row[2]))
            volumes.append(float(row[5]))
        except (ValueError, TypeError, IndexError):
            continue

    def change(period: int):
        if len(closes) < 2:
            return None
        base_index = max(0, len(closes) - period - 1)
        base = closes[base_index]
        if not base:
            return None
        return round((closes[-1] / base - 1) * 100, 2)

    volume_ratio = None
    if len(volumes) >= 6 and volumes[-1] > 0:
        previous = volumes[max(0, len(volumes) - 21) : -1]
        average = sum(previous) / len(previous) if previous else 0
        if average:
            volume_ratio = round(volumes[-1] / average, 2)
    return {
        "code": code,
        "ret5": change(5),
        "ret20": change(20),
        "volume_ratio": volume_ratio,
        "kline_date": dates[-1] if dates else None,
        "history_days": len(closes),
    }


def get_recent_reasons(days: int) -> dict[str, list[dict]]:
    reasons: dict[str, list[dict]] = defaultdict(list)
    fields = THS_FIELDS
    for offset in range(days):
        date = TODAY - dt.timedelta(days=offset)
        date_text = date.strftime("%Y%m%d")
        page = 1
        items = []
        while page <= 3:
            params = {
                "page": page,
                "limit": 200,
                "field": fields,
                "filter": "HS,GEM2STAR",
                "order_field": "330324",
                "order_type": 0,
                "date": date_text,
            }
            url = THS_URL + "?" + urllib.parse.urlencode(params)
            try:
                payload = fetch_json(url, "https://data.10jqka.com.cn/mobile/limitup/v2/index.html")
            except Exception as exc:
                print(f"涨停原因：{date_text} 获取失败：{exc}", flush=True)
                break
            data = payload.get("data") or {}
            items = data.get("info") or []
            for item in items:
                if item.get("code") and item.get("reason_type"):
                    reasons[item["code"]].append(
                        {
                            "date": date.isoformat(),
                            "text": clean_text(item["reason_type"]),
                            "high_days": clean_text(item.get("high_days")),
                            "open_num": item.get("open_num") or 0,
                        }
                    )
            total = int((data.get("page") or {}).get("total") or 0)
            if page * 200 >= total or not items:
                break
            page += 1
        if items:
            print(f"涨停原因：{date_text}，{len(items)} 条", flush=True)
    return reasons


def extract_stock(spot: dict, enrichment: dict, history: dict, new_days: int):
    company = enrichment.get("company") or {}
    core = enrichment.get("core") or {}
    basics = (company.get("jbzl") or [{}])[0]
    issue = (company.get("fxxg") or [{}])[0]
    listing_date = (issue.get("LISTING_DATE") or "")[:10] or None
    is_new = False
    if listing_date:
        try:
            is_new = dt.date.fromisoformat(listing_date) > TODAY - dt.timedelta(days=new_days)
        except ValueError:
            pass

    industry_path = clean_text(basics.get("EM2016"))
    industry_parts = [part for part in industry_path.split("-") if part]
    csrc_parts = clean_text(basics.get("INDUSTRYCSRC1")).split("-")
    industry = (industry_parts[0] if industry_parts else "") or csrc_parts[-1] or "未分类"
    business_items = [
        item for item in (core.get("hxtc") or []) if item.get("KEY_CLASSIF_CODE") == "003"
    ]
    business_keywords = [clean_text(item.get("KEYWORD")) for item in business_items if item.get("KEYWORD")]
    business = "；".join(
        f"{clean_text(item.get('KEYWORD'))}：{clean_text(item.get('MAINPOINT_CONTENT'))}"
        for item in business_items[:3]
    )
    if not business:
        business = clean_text(basics.get("ORG_PROFILE"))

    industry_names = set(industry_parts)
    themes = []
    boards = []
    for board in sorted(core.get("ssbk") or [], key=lambda item: item.get("BOARD_RANK") or 999):
        name = clean_text(board.get("BOARD_NAME"))
        if not name or name in themes or name in industry_names or name.endswith("板块"):
            continue
        if name in THEME_NOISE or name in industry:
            continue
        themes.append(name)
        boards.append({"name": name, "code": clean_text(board.get("BOARD_CODE"))})

    market_cap = float(spot.get("mktcap") or 0) / 10000  # Sina: 万元 -> 亿元
    float_cap = float(spot.get("nmc") or 0) / 10000
    amount = float(spot.get("amount") or 0) / 100000000
    ret20 = history.get("ret20")
    recent_reasons = enrichment.get("reasons") or []
    if recent_reasons:
        reason = {
            "kind": "event",
            "label": "近期公开涨停归因",
            "date": recent_reasons[0]["date"],
            "text": recent_reasons[0]["text"],
            "source": "同花顺涨停揭秘",
            "url": "https://data.10jqka.com.cn/mobile/limitup/v2/index.html",
            "high_days": recent_reasons[0].get("high_days") or "",
        }
    elif ret20 is not None and ret20 > 0:
        fragments = [f"近20个交易日上涨 {ret20:.2f}%"]
        if history.get("ret5") is not None:
            fragments.append(f"近5日 {history['ret5']:+.2f}%")
        if history.get("volume_ratio") is not None:
            fragments.append(f"最新成交量为此前20日均量的 {history['volume_ratio']:.2f} 倍")
        if themes:
            fragments.append("题材映射：" + "、".join(themes[:3]))
        reason = {
            "kind": "market",
            "label": "量价与题材观察",
            "date": history.get("kline_date"),
            "text": "；".join(fragments) + "。这是行情归因，不代表已确认的事件因果。",
            "source": "新浪财经日K、东方财富F10",
            "url": "https://finance.sina.com.cn/realstock/company/" + spot["symbol"] + "/nc.shtml",
        }
    else:
        reason = {
            "kind": "none",
            "label": "近期表现",
            "date": history.get("kline_date"),
            "text": (
                f"近20个交易日 {ret20:+.2f}%，当前没有上涨归因可记录。"
                if ret20 is not None
                else "近期历史行情数据未覆盖，暂不作上涨归因。"
            ),
            "source": "新浪财经日K",
            "url": "https://finance.sina.com.cn/realstock/company/" + spot["symbol"] + "/nc.shtml",
        }

    return {
        "code": spot["code"],
        "name": clean_text(spot.get("name")),
        "symbol": spot["symbol"],
        "market": market_prefix(spot["symbol"]),
        "security_type": clean_text(basics.get("SECURITY_TYPE")),
        "industry": industry,
        "industry_path": industry_path,
        "region": clean_text(basics.get("PROVINCE")),
        "listing_date": listing_date,
        "is_new": is_new,
        "company": clean_text(basics.get("ORG_NAME")),
        "business": truncate(business, 620),
        "business_keywords": business_keywords[:5],
        "profile": truncate(basics.get("ORG_PROFILE"), 420),
        "themes": themes[:10],
        "price": float(spot.get("trade") or 0),
        "day_change": float(spot.get("changepercent") or 0),
        "market_cap": round(market_cap, 2),
        "float_cap": round(float_cap, 2),
        "amount": round(amount, 3),
        "turnover": float(spot.get("turnoverratio") or 0),
        "pe": float(spot.get("per") or 0),
        "pb": float(spot.get("pb") or 0),
        "ret5": history.get("ret5"),
        "ret20": ret20,
        "volume_ratio": history.get("volume_ratio"),
        "quote_date": history.get("kline_date"),
        "reason": reason,
        "recent_reasons": recent_reasons[:3],
        "source_url": "https://quote.eastmoney.com/" + spot["symbol"] + ".html",
        "leader_tags": [],
        "leader_ranks": {},
        "priority": 0,
    }


def add_leader_labels(stocks: list[dict]):
    groups: dict[str, list[dict]] = defaultdict(list)
    for stock in stocks:
        groups[stock["industry"]].append(stock)

    for industry, members in groups.items():
        metrics = {
            "scale": ("market_cap", "规模龙头"),
            "active": ("amount", "成交活跃"),
            "momentum": ("ret20", "20日动量"),
        }
        for metric, (field, label) in metrics.items():
            ranked = sorted(
                members,
                key=lambda item: item.get(field) if item.get(field) is not None else -math.inf,
                reverse=True,
            )
            for index, stock in enumerate(ranked[:10], start=1):
                stock["leader_ranks"][metric] = index
            if ranked and ranked[0].get(field) is not None:
                if metric != "momentum" or ranked[0].get("ret20", 0) > 0:
                    ranked[0]["leader_tags"].append(label)

        for stock in members:
            scale = stock["leader_ranks"].get("scale", 999)
            active = stock["leader_ranks"].get("active", 999)
            momentum = stock["leader_ranks"].get("momentum", 999)
            best = min(scale, active, momentum)
            stock["priority"] = (
                (10000 if best == 1 else 5000 if best <= 3 else 1000 if best <= 10 else 0)
                + min(math.log10(max(stock["market_cap"], 1)) * 100, 500)
                + min(stock["amount"] * 2, 300)
                + (120 if stock["reason"]["kind"] == "event" else 0)
            )
    stocks.sort(key=lambda item: (-item["priority"], item["code"]))


def run(args):
    DATA.mkdir(parents=True, exist_ok=True)
    spot_list = get_stock_list()
    source_total = len(spot_list)
    excluded_st = [s for s in spot_list if "ST" in s.get("name", "").upper() or "退" in s.get("name", "")]
    spot_list = [s for s in spot_list if s not in excluded_st]
    if args.limit:
        # A deterministic cross-market sample for quick development checks.
        spot_list = spot_list[: args.limit]
    print(f"剔除 ST/退市标记 {len(excluded_st)} 只，待核验 {len(spot_list)} 只", flush=True)

    reasons = get_recent_reasons(args.reason_days)
    enrichments: dict[str, dict] = {}
    failures = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(get_company_and_core, stock): stock for stock in spot_list}
        for index, future in enumerate(concurrent.futures.as_completed(futures), start=1):
            stock = futures[future]
            try:
                enrichments[stock["code"]] = future.result()
            except Exception as exc:
                failures.append({"code": stock["code"], "stage": "F10", "error": str(exc)})
            if index % 100 == 0 or index == len(spot_list):
                print(f"公司资料与题材：{index}/{len(spot_list)}", flush=True)

    histories: dict[str, dict] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(get_kline, stock): stock for stock in spot_list}
        for index, future in enumerate(concurrent.futures.as_completed(futures), start=1):
            stock = futures[future]
            try:
                histories[stock["code"]] = future.result()
            except Exception as exc:
                failures.append({"code": stock["code"], "stage": "K线", "error": str(exc)})
                histories[stock["code"]] = {"code": stock["code"]}
            if index % 200 == 0 or index == len(spot_list):
                print(f"近期行情：{index}/{len(spot_list)}", flush=True)

    stocks = []
    excluded_new = 0
    for spot in spot_list:
        enrichment = enrichments.get(spot["code"], {})
        enrichment["reasons"] = reasons.get(spot["code"], [])
        stock = extract_stock(spot, enrichment, histories.get(spot["code"], {}), args.new_days)
        if stock["is_new"]:
            excluded_new += 1
            continue
        stocks.append(stock)
    add_leader_labels(stocks)

    quote_dates = [s["quote_date"] for s in stocks if s.get("quote_date")]
    payload = {
        "meta": {
            "generated_at": dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec="seconds"),
            "quote_date": max(quote_dates) if quote_dates else TODAY.isoformat(),
            "source_total": source_total,
            "count": len(stocks),
            "excluded_st": len(excluded_st),
            "excluded_new": excluded_new,
            "new_days": args.new_days,
            "reason_days": args.reason_days,
            "reason_event_count": sum(s["reason"]["kind"] == "event" for s in stocks),
            "leader_count": sum(bool(s["leader_tags"]) for s in stocks),
            "kline_coverage": sum(s.get("ret20") is not None for s in stocks),
            "failed_count": len(failures),
            "sources": [
                {"name": "新浪财经", "usage": "A股名单、收盘行情快照与近32日历史日K"},
                {"name": "东方财富F10", "usage": "上市日期、行业、题材、主营业务与公司简介"},
                {"name": "腾讯证券", "usage": "部分北交所个股日K的备用来源"},
                {"name": "同花顺涨停揭秘", "usage": "近期公开涨停原因"},
            ],
            "reference_projects": [
                {"name": "codemvper/Stock-Flashcards", "url": "https://github.com/codemvper/Stock-Flashcards"},
                {"name": "akfamily/akshare", "url": "https://github.com/akfamily/akshare"},
            ],
        },
        "stocks": stocks,
    }
    json_path = DATA / "stocks.json"
    js_path = DATA / "stocks.js"
    json_path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    js_path.write_text(
        "window.STOCK_DATA=" + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )
    if failures:
        (DATA / "update_errors.json").write_text(
            json.dumps(failures, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    elif (DATA / "update_errors.json").exists():
        (DATA / "update_errors.json").unlink()
    print(
        f"完成：{len(stocks)} 只；新股剔除 {excluded_new} 只；"
        f"公开涨停归因 {payload['meta']['reason_event_count']} 只；失败 {len(failures)} 条。",
        flush=True,
    )
    print(f"数据文件：{js_path}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="更新 A 股识卡数据")
    parser.add_argument("--limit", type=int, default=0, help="仅处理前 N 只，用于测试")
    parser.add_argument("--workers", type=int, default=10, help="并发请求数，默认 10")
    parser.add_argument("--new-days", type=int, default=365, help="上市不足多少天算新股，默认 365")
    parser.add_argument("--reason-days", type=int, default=14, help="回溯多少自然日的涨停原因")
    run(parser.parse_args())
