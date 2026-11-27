import json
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

    def test_english_locale_wraps_a_short_topic(self) -> None:
        got = title.propose(
            {"title": "Fix login crash", "atMs": 1764288000000},
            self.cfg("en"),
        )
        self.assertEqual(got["reason"], "wrapped")
        self.assertIn(" | fix | ", got["title"])


if __name__ == "__main__":
    raise SystemExit(unittest.main())
