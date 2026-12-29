#!/usr/bin/env python3
"""토스증권 Open API의 시세 조회 전용 클라이언트예요.

주문·계좌·보유 종목 API는 호출하지 않아요. 일봉/분봉과 현재가만 읽어요.
"""

from __future__ import annotations

import csv
import json
import math
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

DEFAULT_BASE_URL = "https://openapi.tossinvest.com"
TOKEN_PATH = "/oauth2/token"
CANDLES_PATH = "/api/v1/candles"
PRICES_PATH = "/api/v1/prices"
ALLOWED_PATHS = {TOKEN_PATH, CANDLES_PATH, PRICES_PATH}

KST = timezone(timedelta(hours=9))
MIN_REQUEST_INTERVAL = 0.25
MAX_RETRIES = 3
MAX_CANDLES_PER_PAGE = 200
MAX_CANDLES_REQUEST = 1000


class ConfigError(Exception):
    """설정이 빠졌을 때 나는 오류예요."""


class TossAPIError(Exception):
    """토스증권 API가 오류를 돌려줬을 때 나는 오류예요."""

    def __init__(
        self,
        message: str,
        *,
        status: int | None = None,
        code: str = "",
        request_id: str = "",
        retry_after: float | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.request_id = request_id
        self.retry_after = retry_after


class DataQualityError(Exception):
    """받은 시세 데이터가 기대한 형식이 아닐 때 나는 오류예요."""


def load_env(path: str | Path = ".env") -> dict[str, str]:
    """간단한 .env 파일을 읽어요. 이미 있는 환경변수를 덮어쓰지는 않아요."""

    values: dict[str, str] = {}
    env_path = Path(path)
    if not env_path.exists():
        return values
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        if key:
            values[key] = value
    return values


def credentials(env_path: str | Path = ".env") -> tuple[str, str]:
    """클라이언트 ID와 시크릿을 환경변수나 .env에서 읽어요."""

    env = load_env(env_path)
    client_id = os.environ.get("TOSS_CLIENT_ID") or env.get("TOSS_CLIENT_ID")
    client_secret = os.environ.get("TOSS_CLIENT_SECRET") or env.get("TOSS_CLIENT_SECRET")
    env_path_obj = Path(env_path)
    if not env_path_obj.exists():
        raise ConfigError(
            ".env가 없어요. .env.example을 복사해 .env를 만들고 "
            "WTS 설정 > Open API에서 받은 키를 채워 주세요."
        )
    if not client_id or not client_secret:
        raise ConfigError(
            ".env의 TOSS_CLIENT_ID 또는 TOSS_CLIENT_SECRET이 비어 있어요. "
            "WTS 설정 > Open API에서 받은 키를 채워 주세요."
        )
    return client_id, client_secret


def _parse_timestamp(value: Any) -> datetime:
    if not isinstance(value, str):
        raise DataQualityError("캔들 시각(timestamp)이 문자열이 아니에요.")
    text = value.strip().replace("Z", "+00:00")
    try:
        stamp = datetime.fromisoformat(text)
    except ValueError as error:
        raise DataQualityError(f"캔들 시각을 읽을 수 없어요: {value}") from error
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=KST)
    return stamp.astimezone(KST)


def _to_number(value: Any, field: str, position: int) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError) as error:
        raise DataQualityError(f"{position + 1}번째 캔들의 {field}가 숫자가 아니에요: {value!r}") from error
    if not math.isfinite(number):
        raise DataQualityError(f"{position + 1}번째 캔들의 {field}가 유한하지 않아요.")
    return number


def _to_price(value: Any, field: str, position: int) -> float:
    number = _to_number(value, field, position)
    if number <= 0:
        raise DataQualityError(f"{position + 1}번째 캔들의 {field}가 0 이하예요: {number}")
    return number


def candles_to_rows(candles: list[Any], interval: str) -> list[dict[str, Any]]:
    """API 캔들 목록을 기존 계산 로직이 쓰는 행 형식으로 바꿔요."""

    if not isinstance(candles, list):
        raise DataQualityError("캔들 응답이 목록이 아니에요.")
    if interval not in {"1d", "1m"}:
        raise ValueError(f"지원하지 않는 주기예요: {interval}")

    rows: list[dict[str, Any]] = []
    seen_dates: dict[str, int] = {}
    for position, candle in enumerate(candles):
        if not isinstance(candle, dict):
            raise DataQualityError(f"{position + 1}번째 캔들이 객체가 아니에요.")
        missing = [key for key in ("timestamp", "openPrice", "highPrice", "lowPrice", "closePrice", "volume") if key not in candle]
        if missing:
            raise DataQualityError(f"{position + 1}번째 캔들에 필요한 값이 없어요: {', '.join(missing)}")

        stamp = _parse_timestamp(candle["timestamp"])
        if interval == "1d" and (stamp.hour, stamp.minute, stamp.second, stamp.microsecond) != (0, 0, 0, 0):
            raise DataQualityError(f"{stamp.date()} 일봉 시각이 자정이 아니에요: {candle['timestamp']}")

        open_price = _to_price(candle["openPrice"], "openPrice", position)
        high_price = _to_price(candle["highPrice"], "highPrice", position)
        low_price = _to_price(candle["lowPrice"], "lowPrice", position)
        close_price = _to_price(candle["closePrice"], "closePrice", position)
        volume = _to_number(candle["volume"], "volume", position)
        if volume < 0:
            raise DataQualityError(f"{stamp.date()} 거래량이 0보다 작아요: {volume}")
        if low_price > min(open_price, close_price) or high_price < max(open_price, close_price):
            raise DataQualityError(
                f"{stamp.date()} OHLC가 서로 맞지 않아요: "
                f"시가 {open_price}, 고가 {high_price}, 저가 {low_price}, 종가 {close_price}"
            )

        day = stamp.date().isoformat()
        if day in seen_dates:
            raise DataQualityError(f"{day} 캔들이 중복됐어요. (첫 위치 {seen_dates[day] + 1}, 현재 위치 {position + 1})")
        seen_dates[day] = position
        rows.append(
            {
                "date": day,
                "open": open_price,
                "high": high_price,
                "low": low_price,
                "close": close_price,
                "volume": volume,
            }
        )

    rows.sort(key=lambda row: row["date"])
    return rows


def validate_rows(rows: list[dict[str, Any]], source: str = "데이터") -> list[dict[str, Any]]:
    """CSV로 다시 읽었을 때도 같은 형식을 검사해요."""

    if not isinstance(rows, list):
        raise DataQualityError(f"{source} 행이 목록이 아니에요.")
    if not rows:
        raise DataQualityError(f"{source}에 행이 없어요.")
    required = {"date", "open", "high", "low", "close", "volume"}
    issues: list[str] = []
    seen: dict[str, int] = {}
    clean: list[dict[str, Any]] = []
    for position, row in enumerate(rows):
        if not isinstance(row, dict):
            issues.append(f"{position + 1}번째 행이 객체가 아니에요.")
            continue
        missing = sorted(required - set(row))
        if missing:
            issues.append(f"{position + 1}번째 행에 필요한 값이 없어요: {', '.join(missing)}")
            continue
        try:
            day = str(row["date"])
            parsed = {
                "date": day,
                "open": float(row["open"]),
                "high": float(row["high"]),
                "low": float(row["low"]),
                "close": float(row["close"]),
                "volume": float(row["volume"]),
            }
        except (TypeError, ValueError):
            issues.append(f"{position + 1}번째 행에 숫자가 아닌 값이 있어요.")
            continue
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day):
            issues.append(f"{position + 1}번째 행 날짜가 YYYY-MM-DD가 아니에요: {day}")
            continue
        if min(parsed["open"], parsed["high"], parsed["low"], parsed["close"]) <= 0 or parsed["volume"] < 0:
            issues.append(f"{day} 가격이나 거래량이 0 이하예요.")
            continue
        if parsed["low"] > min(parsed["open"], parsed["close"]) or parsed["high"] < max(parsed["open"], parsed["close"]):
            issues.append(f"{day} OHLC가 서로 맞지 않아요.")
            continue
        if day in seen:
            issues.append(f"{day} 날짜가 두 번 나왔어요. (첫 위치 {seen[day] + 1}, 현재 위치 {position + 1})")
            continue
        seen[day] = position
        clean.append(parsed)

    if issues:
        preview = " / ".join(issues[:5])
        suffix = "" if len(issues) <= 5 else f" 외 {len(issues) - 5}개"
        raise DataQualityError(f"{source} 데이터에 문제가 있어요: {preview}{suffix}")
    clean.sort(key=lambda row: row["date"])
    return clean


def _format_number(value: float) -> str:
    number = float(value)
    if number.is_integer():
        return str(int(number))
    return f"{number:.6f}".rstrip("0").rstrip(".")


def write_rows(rows: list[dict[str, Any]], path: str | Path) -> Path:
    """행을 CSV로 저장해요. 임시 파일에 쓴 뒤 교체해서 중간 파일이 남지 않게 해요."""

    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + ".tmp")
    with temporary.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(
            handle,
            fieldnames=["date", "open", "high", "low", "close", "volume"],
        )
        writer.writeheader()
        for row in rows:
            writer.writerow(
                {
                    "date": row["date"],
                    "open": _format_number(row["open"]),
                    "high": _format_number(row["high"]),
                    "low": _format_number(row["low"]),
                    "close": _format_number(row["close"]),
                    "volume": _format_number(row["volume"]),
                }
            )
    temporary.replace(target)
    return target


def read_rows(path: str | Path, source: str | None = None) -> list[dict[str, Any]]:
    """CSV를 읽어 기존 계산 로직이 쓰는 형식으로 돌려줘요."""

    import csv

    source_label = source or str(path)
    with Path(path).open(newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames:
            raise DataQualityError(f"{source_label}에 머리글이 없어요.")
        missing = {"date", "open", "high", "low", "close", "volume"} - set(reader.fieldnames)
        if missing:
            raise DataQualityError(f"{source_label}에 필요한 열이 없어요: {', '.join(sorted(missing))}")
        rows = list(reader)
    return validate_rows(rows, source=source_label)


class TossClient:
    """OAuth2 클라이언트 자격으로 읽기 전용 시세만 요청하는 클라이언트예요."""

    def __init__(
        self,
        client_id: str,
        client_secret: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = 15.0,
    ) -> None:
        self.client_id = client_id
        self.client_secret = client_secret
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self._token: str | None = None
        self._token_expires_at = 0.0
        self._last_request_at = 0.0

    @classmethod
    def from_env(cls, env_path: str | Path = ".env", **kwargs: Any) -> "TossClient":
        client_id, client_secret = credentials(env_path)
        return cls(client_id, client_secret, **kwargs)

    def _throttle(self) -> None:
        elapsed = time.monotonic() - self._last_request_at
        if elapsed < MIN_REQUEST_INTERVAL:
            time.sleep(MIN_REQUEST_INTERVAL - elapsed)
        self._last_request_at = time.monotonic()

    def _access_token(self, *, force: bool = False) -> str:
        now = time.time()
        if not force and self._token and self._token_expires_at > now + 30:
            return self._token
        form = {
            "grant_type": "client_credentials",
            "client_id": self.client_id,
            "client_secret": self.client_secret,
        }
        payload = self._request("POST", TOKEN_PATH, form=form, auth=False)
        token = payload.get("access_token")
        expires_in = payload.get("expires_in")
        if not isinstance(token, str) or not token:
            raise TossAPIError("토큰 응답에 access_token이 없어요.")
        try:
            expires_in_value = int(expires_in)
        except (TypeError, ValueError) as error:
            raise TossAPIError("토큰 응답에 expires_in이 올바른 숫자가 아니에요.") from error
        if expires_in_value <= 0:
            raise TossAPIError("토큰 만료 시간이 0 이하예요.")
        self._token = token
        self._token_expires_at = time.time() + expires_in_value
        return token

    @staticmethod
    def _retry_after(headers: Any, data: dict[str, Any]) -> float | None:
        value = headers.get("Retry-After") if headers else None
        if value:
            try:
                return max(0.0, float(value))
            except ValueError:
                pass
        seconds = data.get("retryAfterSeconds")
        if isinstance(seconds, (int, float)):
            return max(0.0, float(seconds))
        return None

    def _http_error(self, status: int, raw: str, headers: Any) -> TossAPIError:
        payload: Any = None
        try:
            payload = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            payload = None

        error: Any = payload.get("error") if isinstance(payload, dict) else None
        data: dict[str, Any] = {}
        if isinstance(error, dict):
            code = str(error.get("code") or "")
            message = str(error.get("message") or "")
            request_id = str(error.get("requestId") or "")
            raw_data = error.get("data")
            if isinstance(raw_data, dict):
                data = raw_data
        elif isinstance(error, str):
            code = error
            message = str(payload.get("error_description") or "") if isinstance(payload, dict) else ""
            request_id = ""
        else:
            code = ""
            message = ""
            request_id = ""

        if not message:
            message = "토스증권이 오류를 반환했어요."
        hint = ""
        if status == 401:
            hint = "client_id/client_secret이 틀렸거나 클라이언트가 비활성 상태예요. WTS 설정 > Open API에서 키를 다시 확인해 주세요."
        elif status == 403:
            hint = "허용되지 않은 IP에서 요청했어요. WTS 설정 > Open API > 허용 IP 관리에서 이 서버 IP를 등록해 주세요."
        elif status == 404:
            hint = "종목 심볼을 확인할 수 없어요. 국내 주식은 6자리 코드(035420), 해외는 티커(AAPL)로 입력해 주세요."
        elif status == 429:
            hint = "호출 한도를 넘었어요. 잠시 후 다시 시도해 주세요."
        if data.get("field") or data.get("allowedValues"):
            detail = f"field={data.get('field')}" if data.get("field") else ""
            allowed = data.get("allowedValues")
            if allowed:
                detail = f"{detail}, 허용값={allowed}" if detail else f"허용값={allowed}"
            if detail:
                message = f"{message} ({detail})"
        if request_id:
            message = f"{message} 요청 ID: {request_id}"
        if hint:
            message = f"{message} {hint}"
        return TossAPIError(
            message,
            status=status,
            code=code,
            request_id=request_id,
            retry_after=self._retry_after(headers, data),
        )

    def _send(self, method: str, url: str, headers: dict[str, str], body: bytes | None) -> Any:
        request = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read()
                charset = response.headers.get_content_charset() or "utf-8"
                text = raw.decode(charset, errors="replace")
                if not text.strip():
                    return {}
                return json.loads(text)
        except urllib.error.HTTPError as error:
            raw = error.read().decode("utf-8", errors="replace")
            error.close()
            raise self._http_error(error.code, raw, error.headers) from error
        except urllib.error.URLError as error:
            raise TossAPIError(
                f"토스증권 서버에 연결하지 못했어요. 네트워크와 방화벽 상태를 확인해 주세요. ({error.reason})"
            ) from error
        except TimeoutError as error:
            raise TossAPIError("토스증권 응답이 시간 안에 오지 않았어요. 잠시 후 다시 시도해 주세요.") from error
        except json.JSONDecodeError as error:
            raise TossAPIError("토스증권 응답을 JSON으로 읽지 못했어요. 서비스 상태를 확인해 주세요.") from error

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        form: dict[str, str] | None = None,
        json_body: Any = None,
        auth: bool = True,
    ) -> Any:
        if path not in ALLOWED_PATHS:
            raise PermissionError(f"읽기 전용이 아닌 경로는 호출하지 않아요: {path}")

        url = self.base_url + path
        if params:
            url += "?" + urllib.parse.urlencode(params, safe=":")

        headers = {
            "Accept": "application/json",
            "User-Agent": "my-agent-toss-setup/1.0",
        }
        if form is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            body: bytes | None = urllib.parse.urlencode(form).encode("utf-8")
        elif json_body is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
        else:
            body = None

        last_error: TossAPIError | None = None
        for attempt in range(2):
            if auth:
                try:
                    token = self._access_token(force=(attempt == 1))
                except TossAPIError:
                    raise
                headers["Authorization"] = f"Bearer {token}"
            for attempt2 in range(MAX_RETRIES):
                self._throttle()
                try:
                    return self._send(method, url, headers, body)
                except TossAPIError as error:
                    last_error = error
                    if error.status == 401:
                        if not auth:
                            raise
                        break
                    if error.status not in {429, 500, 502, 503, 504}:
                        raise
                    if attempt2 == MAX_RETRIES - 1:
                        break
                    wait = error.retry_after if error.retry_after is not None else min(2 ** attempt2, 10)
                    time.sleep(wait)
            if last_error is not None and last_error.status == 401 and attempt == 0:
                continue
            if last_error is not None:
                raise last_error
        raise TossAPIError("토스증권 요청을 완료하지 못했어요.")

    def get_candles(
        self,
        symbol: str,
        *,
        interval: str = "1d",
        count: int = 200,
        before: str | None = None,
    ) -> tuple[list[Any], str | None]:
        if interval not in {"1d", "1m"}:
            raise ValueError(f"지원하지 않는 주기예요: {interval}")
        if not 1 <= count <= MAX_CANDLES_PER_PAGE:
            raise ValueError(f"count는 1~{MAX_CANDLES_PER_PAGE} 사이여야 해요.")
        params: dict[str, Any] = {"symbol": symbol, "interval": interval, "count": count}
        if before:
            params["before"] = before
        payload = self._request("GET", CANDLES_PATH, params=params)
        result = payload.get("result")
        if not isinstance(result, dict):
            raise TossAPIError("캔들 응답이 예상과 달라요. result 객체가 없어요.")
        candles = result.get("candles")
        if not isinstance(candles, list):
            raise TossAPIError("캔들 응답에 candles 목록이 없어요.")
        return candles, result.get("nextBefore")

    def fetch_candles(
        self,
        symbol: str,
        *,
        interval: str = "1d",
        count: int = 245,
        max_pages: int = 20,
    ) -> list[dict[str, Any]]:
        if not 1 <= count <= MAX_CANDLES_REQUEST:
            raise ValueError(f"count는 1~{MAX_CANDLES_REQUEST} 사이여야 해요.")
        collected: list[Any] = []
        seen: set[str] = set()
        before: str | None = None
        pages = 0
        while len(collected) < count and pages < max_pages:
            pages += 1
            want = min(MAX_CANDLES_PER_PAGE, count - len(collected))
            batch, next_before = self.get_candles(symbol, interval=interval, count=want, before=before)
            if not batch:
                break
            new_rows = 0
            for candle in batch:
                key = candle.get("timestamp") if isinstance(candle, dict) else None
                if key in seen:
                    continue
                seen.add(key)
                collected.append(candle)
                new_rows += 1
            if new_rows == 0 or not next_before:
                break
            before = next_before

        if not collected:
            raise DataQualityError("토스증권에서 캔들을 하나도 받지 못했어요.")
        rows = candles_to_rows(collected, interval)
        return rows

    def get_prices(self, symbols: str | list[str]) -> list[dict[str, Any]]:
        if isinstance(symbols, str):
            symbols = [symbols]
        unique = list(dict.fromkeys(symbols))
        if not unique:
            raise ValueError("종목 심볼이 비어 있어요.")
        if len(unique) > MAX_CANDLES_PER_PAGE:
            raise ValueError(f"한 번에 최대 {MAX_CANDLES_PER_PAGE}종목까지 조회할 수 있어요.")
        for symbol in unique:
            if not re.fullmatch(r"[A-Za-z0-9.\-]+", symbol):
                raise ValueError(f"심볼 형식이 맞지 않아요: {symbol}")
        payload = self._request("GET", PRICES_PATH, params={"symbols": ",".join(unique)})
        result = payload.get("result")
        if not isinstance(result, list):
            raise TossAPIError("현재가 응답이 예상과 달라요. result 목록이 없어요.")
        return result