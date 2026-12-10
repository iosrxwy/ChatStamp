import json
import os
import unittest
from pathlib import Path

import title  # noqa: E402

ROOT = Path(__file__).resolve().parent


class ProposeTest(unittest.TestCase):
    def cfg(self, locale: str = "zh") -> dict:
        return {"locale": locale, "timezone": "Asia/Shanghai"}

    def test_wraps_a_clear_chinese_title(self) -> None:
        got = title.propose(
            {"title": "优化批次文字显示", "atMs": 1764288000000},
            self.cfg(),
        )
        self.assertEqual(got["reason"], "wrapped")
        self.assertTrue(got["title"].endswith("｜优化｜批次文字显示"))
        self.assertRegex(got["title"], r"^\d{4}｜")

    def test_leaves_a_formatted_title(self) -> None:
        got = title.propose(
            {"title": "1127｜探索｜Orca皮肤与标题插件", "atMs": 1764288000000},
            self.cfg(),
        )
        self.assertEqual(got, {"title": None, "reason": "formatted"})

    def test_asks_for_the_body_when_the_title_is_a_question(self) -> None:
        got = title.propose({"title": "能不能把会话名改成统一格式？", "atMs": 1}, self.cfg())
        self.assertEqual(got["reason"], "need-body")

    def test_names_from_the_user_clause(self) -> None:
        got = title.propose(
            {
                "title": "Grok",
                "user": "帮我修一下朋友圈封面闪退，打开就退出",
                "assistant": "已经修好了。",
                "atMs": 1764288000000,
            },
            self.cfg(),
        )
        self.assertEqual(got["reason"], "from-body")
        self.assertIn("｜修复｜", got["title"])
        self.assertNotIn("？", got["title"])
        self.assertLessEqual(len(got["title"].split("｜", 2)[2]), 18)

    def test_does_not_invent_chinese_from_english(self) -> None:
        got = title.propose(
            {
                "title": "Untitled",
                "user": "Please refactor the session rename flow",
                "assistant": "Done.",
                "atMs": 1,
            },
            self.cfg("zh"),
        )
        self.assertIsNone(got["title"])

    def test_host_tool_line_is_not_a_title(self) -> None:
        got = title.propose(
            {
                "title": 'Antigravity Chat - execute: SCRATCH="/Users/junlin/.gemini"',
                "user": "常用功能，底栏长安操作，有用户81版本中这些操作失效了，你检查下。看看是不是有问题",
                "assistant": "已补齐新底栏的底栏长按适配。",
                "atMs": 1764288000000,
            },
            self.cfg(),
        )
        self.assertEqual(got["reason"], "from-body")
        self.assertIn("｜修复｜底栏长按失效", got["title"])

    def test_share_jump_uses_the_feature_not_the_tool(self) -> None:
        got = title.propose(
            {
                "title": "Antigravity Chat - Antigravity",
                "user": "看下我的WCRefinePro它负责无后台分享、无后台消息详情，有用户反馈注入了也无法分享跳转了",
                "assistant": "分享跳转的核心 Hook 仍在 Pro 里，最新包有栈溢出崩溃。",
                "atMs": 1764288000000,
            },
            self.cfg(),
        )
        self.assertIn("｜修复｜无后台分享跳转", got["title"])

    def test_pointer_reuses_the_linked_topic(self) -> None:
        got = title.propose(
            {
                "title": "Antigravity Chat",
                "user": "orcaSessionId: 93a8045a-5f69-4cd8-a626-8b0a2612b549 修复下这个问题",
                "assistant": "",
                "linkedTitle": "1206｜探索｜通讯录描边点击卡死",
                "atMs": 1764288000000,
            },
            self.cfg(),
        )
        self.assertEqual(got["reason"], "from-body")
        self.assertIn("｜修复｜通讯录描边点击卡死", got["title"])

    def test_english_locale_wraps_a_short_topic(self) -> None:
        got = title.propose(
            {"title": "Fix login crash", "atMs": 1764288000000},
            self.cfg("en"),
        )
        self.assertEqual(got["reason"], "wrapped")
        self.assertIn(" | fix | ", got["title"])



class TimezoneFallbackTest(unittest.TestCase):
    def test_shanghai_falls_back_to_fixed_offset_without_tzdata(self) -> None:
        from datetime import timezone as tz_utc
        from unittest import mock
        from zoneinfo import ZoneInfoNotFoundError

        with mock.patch.object(title, "ZoneInfo", side_effect=ZoneInfoNotFoundError("missing")):
            tz = title._load_timezone("Asia/Shanghai")
            self.assertEqual(tz.utcoffset(None).total_seconds(), 8 * 3600)
            self.assertIs(title._load_timezone("UTC"), tz_utc.utc)
            other = title._load_timezone("Europe/Berlin")
            self.assertIsNotNone(other)

    def test_propose_works_with_fallback_timezone(self) -> None:
        from unittest import mock
        from zoneinfo import ZoneInfoNotFoundError

        with mock.patch.object(title, "ZoneInfo", side_effect=ZoneInfoNotFoundError("missing")):
            got = title.propose(
                {"title": "优化批次文字显示", "atMs": 1764288000000},
                {"locale": "zh", "timezone": "Asia/Shanghai"},
            )
        self.assertEqual(got["reason"], "wrapped")
        self.assertRegex(got["title"], r"^\d{4}｜优化｜批次文字显示$")


class CliUtf8Test(unittest.TestCase):
    def test_cli_round_trips_chinese_json_as_utf8(self) -> None:
        import subprocess
        import sys

        payload = {"title": "优化批次文字显示", "atMs": 1764288000000}
        env = {
            key: value
            for key, value in os.environ.items()
            if key.upper() not in ("PYTHONUTF8", "PYTHONIOENCODING")
        }
        proc = subprocess.run(
            [sys.executable, str(ROOT / "title.py")],
            input=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            capture_output=True,
            env=env,
            timeout=30,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", "replace"))
        data = json.loads(proc.stdout.decode("utf-8"))
        self.assertEqual(data["reason"], "wrapped")
        self.assertIn("批次文字显示", data["title"])


if __name__ == "__main__":
    raise SystemExit(unittest.main())
