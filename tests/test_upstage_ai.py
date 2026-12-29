"""AI 답을 검사하는 부분과 서버의 AI·리포트 주소를 확인해요. 진짜 AI는 부르지 않아요."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import upstage_ai as ai  # noqa: E402
from live_server import Feed, Report, make_handler  # noqa: E402

RULE = {"useVwap": 1, "useTrend": 1, "volumeMultiple": 1.5, "breakout": 0, "rsiMax": 0, "maxGap": 0, "buyFrom": 105, "buyUntil": 355,
        "maxEntries": 3, "stopLoss": 0.01, "target": 0.015, "trail": 0, "maxHold": 0}
ASK = {"rule": RULE, "report": "손절 132건 중 31건은 돌아왔어요. 승률 23.56%", "tries": [], "wish": ""}
REPLY = {"findings": [{"what": "휩쏘가 많아요.", "evidence": "손절 132건 중 31건이에요."}], "changes": ["손절: 2% 떨어지면"], "hypothesis": "줄 거예요.", "watch": "더 잃을 수 있어요."}
TERM = {"id": "stop", "title": "손절", "meaning": "더 잃기 전에 파는 규칙", "care": ""}


def answer(**fields):
    return lambda *_: fields


class CheckTest(unittest.TestCase):
    def test_options_match_app(self) -> None:
        script = "const R=require('./app/rules.js');console.log(JSON.stringify(R.KNOBS.map(k=>[k.key,k.name,k.choices.map(v=>[v,k.show(v)])])))"
        app = json.loads(subprocess.run(["node", "-e", script], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
        self.assertEqual({key: (name, dict(map(tuple, labels))) for key, name, labels in app}, ai.KNOBS)
        cards = "global.Rules=require('./app/rules.js');require('vm').runInThisContext(require('fs').readFileSync('app/learn.js','utf8'));const c={config:Rules.BASE};" \
                "console.log(JSON.stringify([Object.keys(Learn.cards).filter(k=>Learn.cards[k].meaning(c)&&Learn.cards[k].care),Rules.KNOBS.map(k=>k.term),Learn.split('추적 손절과 손절, 휩쏘').map(x=>x.key).filter(Boolean)]))"
        keys, used, found = json.loads(subprocess.run(["node", "-e", cards], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
        self.assertLessEqual(set(keys), set(ai.TERMS) | {"gap"})
        self.assertLessEqual(set(used), set(keys))
        self.assertEqual(found, ["trail", "stop", "whipsaw"])

    def test_coach_changes_only_listed_values(self) -> None:
        self.assertEqual(ai.coach(ASK, answer(**REPLY))["rule"], {**RULE, "stopLoss": 0.02})
        for bad in (["손절: 50% 떨어지면"], ["손절: 1% 떨어지면"], [], ["사기 시작: 13:00부터", "사기 끝: 12:00까지"]):
            with self.assertRaises(ai.AIError):
                ai.coach(ASK, answer(**{**REPLY, "changes": bad}))
        with self.assertRaises(ai.AIError):
            ai.coach({**ASK, "rule": {**RULE, "stopLoss": 0.5}}, answer(**REPLY))

    def test_made_up_numbers_are_dropped(self) -> None:
        for text, ok in (("승률이 23.56%예요", True), ("승률이 24%쯤이에요", True), ("승률이 41%예요", False), ("많이 잃었어요", False)):
            self.assertEqual(ai.grounded(text, ASK["report"]), ok, text)
        with self.assertRaises(ai.AIError):
            ai.coach(ASK, answer(**{**REPLY, "findings": [{"what": "문제", "evidence": "손절이 999건이에요."}]}))

    def test_grounded_accepts_comma_formatted_numbers(self) -> None:
        report = "수수료와 세금은 1,234원이고, 수수료는 1,234,567원이며, 승률은 42.50%예요."
        for text, ok in (
            ("비용은 1,234원이에요", True),
            ("비용은 1234원이에요", True),
            ("수수료는 1234567원이에요", True),
            ("비용은 1,000원이에요", False),
            ("승률은 42.5%예요", True),
        ):
            self.assertEqual(ai.grounded(text, report), ok, text)

    def test_quiz_keeps_only_questions_solved_again(self) -> None:
        def question(n, **change):
            return {"term": "stop", "question": f"상황 {n}은 무엇일까요?", "answer": f"답{n}", "wrong": ["가", "나", "다"], "explain": "", **change}

        def run(questions, choices):
            replies = iter([{"questions": questions}, {"answers": [{"number": i, "right": c} for i, c in enumerate(choices)]}])
            sent = []
            result = ai.quiz({"terms": [TERM], "feedback": "f"}, lambda *a: sent.append(a) or next(replies))
            return [q["answer"] for q in result["questions"]], sent
        # 답은 0, 1, 2번째 보기에 차례로 들어가요. 세 번째는 맞는 보기가 둘이라 빠져요.
        kept, sent = run([question(1), question(2), question(3)], [[0], [1], [1, 2]])
        self.assertEqual(kept, ["답1", "답2"])
        self.assertNotIn("answer", sent[1][1])
        broken = [question(1, question="답1은?"), question(2, wrong=["가", "가", "나"]), question(3, wrong=["답3", "가", "나"]), question(4, term="none"), question(9, question="319번 사고팔면?"), question(10, question="승률이 35%이고 손익비가 1.8이면?"),
                  question(7, wrong=["가요", "나요", "다요"]), question(8, answer="정답만 아주 길게 이유까지 붙여 써서 티가 나는 보기")]
        self.assertEqual(run([*broken, question(5), question(6)], [[0], [1]])[0], ["답5", "답6"])
        with self.assertRaises(ai.AIError):
            run([question(1), question(2)], [[0], []])

    def test_explain(self) -> None:
        reply = answer(verdict="이해했어요", feedback="맞아요.", next="왜일까요?")
        self.assertEqual(ai.explain({"term": TERM, "text": "더 잃기 전에 파는 것"}, reply)["verdict"], "이해했어요")
        for text, verdict in (("  ", "이해했어요"), ("파는 것", "100점")):
            with self.assertRaises(ai.AIError):
                ai.explain({"term": TERM, "text": text}, answer(verdict=verdict))


class Upstage(BaseHTTPRequestHandler):
    status, reply, seen = 200, "{}", []

    def log_message(self, *_):
        pass

    def do_POST(self):
        self.seen.append((self.headers["Authorization"], json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
        body = json.dumps({"choices": [{"finish_reason": "stop", "message": {"content": self.reply}}]}).encode()
        self.send_response(self.status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class ServerTest(unittest.TestCase):
    def serve(self, handler):
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        Upstage.status, Upstage.seen = 200, []
        self.url = self.serve(make_handler(Feed(None, snapshot=None), Report(self.folder / "report.jsonl", self.folder)))
        for patch in (mock.patch.object(ai, "URL", self.serve(Upstage)), mock.patch.dict(os.environ, {"UPSTAGE_API_KEY": "test-key"})):
            patch.start()
            self.addCleanup(patch.stop)

    def post(self, path, data, **headers):
        request = urllib.request.Request(self.url + path, json.dumps(data).encode(), {"Content-Type": "application/json", **headers})
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as error:
            with error:
                text = error.read()
                return error.code, json.loads(text) if text.startswith(b"{") else None

    def test_ai_request_and_errors(self) -> None:
        Upstage.reply = json.dumps(REPLY)
        status, body = self.post("/api/ai/coach", ASK)
        self.assertEqual((status, body["rule"]), (200, {**RULE, "stopLoss": 0.02}))
        auth, sent = Upstage.seen[0]
        self.assertEqual((auth, sent["model"], sent["response_format"]["json_schema"]["strict"]), ("Bearer test-key", "solar-pro-4", True))
        for code, word in ((401, "키가 맞지"), (429, "1분 뒤"), (500, "오류 500")):
            Upstage.status = code
            status, body = self.post("/api/ai/coach", ASK)
            self.assertEqual(status, 502)
            self.assertIn(word, body["error"])
            self.assertNotIn("test-key", body["error"])
        self.assertEqual(self.post("/api/ai/coach", {**ASK, "rule": {}})[0], 502)
        self.assertEqual(self.post("/api/ai/coach", [])[0], 400)

    def test_missing_key(self) -> None:
        with mock.patch.dict(os.environ, {"UPSTAGE_API_KEY": ""}), mock.patch.object(ai, "load_env", lambda _: {}):
            status, body = self.post("/api/ai/coach", ASK)
        self.assertEqual(status, 502)
        self.assertIn("UPSTAGE_API_KEY", body["error"])

    def test_report_keeps_latest_and_blocks_other_sites(self) -> None:
        for result in ("처음 1/3", "처음 1/3 → 다시 3/3"):
            self.assertEqual(self.post("/api/report", {"id": "q", "kind": "퀴즈", "result": result, "missed": "손절"})[0], 200)
        with urllib.request.urlopen(self.url + "/api/report", timeout=5) as response:
            rows = json.load(response)
        self.assertEqual([r["result"] for r in rows], ["처음 1/3 → 다시 3/3"])
        self.assertEqual(rows[0]["missed"], "손절")
        self.assertEqual(self.post("/api/report", {"id": "x", "kind": "y"}, Origin="https://example.com")[0], 403)
        self.assertEqual(self.post("/api/report", {"id": "x", "kind": "y"}, **{"Content-Type": "text/plain"})[0], 403)
        self.assertEqual(self.post("/api/report", {"id": ""})[0], 400)


if __name__ == "__main__":
    unittest.main()
