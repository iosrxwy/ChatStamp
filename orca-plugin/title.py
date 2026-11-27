#!/usr/bin/env python3
"""Propose one Orca session title. Reads JSON on stdin, writes JSON on stdout.

Stdin: {"title": str, "user": str, "assistant": str, "atMs": number}
Stdout: {"title": str | null, "reason": str}
"""

from __future__ import annotations

import json
import re
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

TYPES_ZH = ("功能", "设计", "修复", "优化", "发布", "探索", "文档", "研究")
TYPES_EN = ("feat", "design", "fix", "perf", "release", "explore", "docs", "research")
_TYPE_ALT = "|".join(TYPES_ZH + TYPES_EN)
TITLE_RE = re.compile(rf"^(\d{{4}})\s*[|｜]\s*({_TYPE_ALT})\s*[|｜]\s*(.+)$")
GENERIC_RE = re.compile(
    r"^(grok|codex|claude|gemini|copilot|cursor|opencode|terminal(?:\s+\d+)?|"
    r"new chat|new conversation|untitled)(\s+chat)?$",
    re.I,
)
_UNCLEAR_EXACT = frozenset(("todo", "test", "asdf", "foo", "bar", "tmp", "untitled", "chat"))
_UNCLEAR_PREFIXES = (
    "untitled",
    "new chat",
    "new conversation",
    "npm err",
    "pnpm err",
    "panic",
    "error:",
    "fatal:",
    "git ",
)
_FENCE = re.compile(r"```.*?```", re.S)
_SECRET = re.compile(
    r"\b(sk-[A-Za-z0-9_-]{8,}|gh[opsu]_[A-Za-z0-9_]{8,}|github_pat_\w{8,})\b"
)
CONFIG = Path.home() / ".config" / "chat-stamp" / "config.json"


def load_config() -> dict:
    data = {"locale": "zh", "timezone": "Asia/Shanghai"}
    if CONFIG.exists():
        try:
            data.update(json.loads(CONFIG.read_text()))
        except (OSError, json.JSONDecodeError):
            pass
    if data.get("locale") not in ("zh", "en"):
        data["locale"] = "zh"
    return data


def topic_has_cjk(text: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", text or ""))


def topic_is_english_phrase(topic: str) -> bool:
    if topic_has_cjk(topic):
        return False
    return len(re.sub(r"[^A-Za-z]", "", topic)) >= 6


def title_ok(title: str, locale: str) -> bool:
    match = TITLE_RE.match((title or "").strip())
    if not match:
        return False
    typ, topic = match.group(2), match.group(3).strip()
    if locale == "zh":
        return typ in TYPES_ZH and not topic_is_english_phrase(topic)
    return typ in TYPES_EN and not topic_has_cjk(topic)


def looks_like_prompt(text: str) -> bool:
    if any(ch in text for ch in "？?。！!\n"):
        return True
    if topic_has_cjk(text):
        return len(text) > 22
    return len(re.findall(r"[A-Za-z0-9]{2,}", text)) > 8


def title_is_clear(title: str) -> bool:
    text = (title or "").strip()
    if not text or GENERIC_RE.match(text):
        return False
    if TITLE_RE.match(text):
        return True
    if looks_like_prompt(text):
        return False
    low = text.lower()
    if low in _UNCLEAR_EXACT or any(low.startswith(prefix) for prefix in _UNCLEAR_PREFIXES):
        return False
    if topic_has_cjk(text):
        return True
    return len(re.findall(r"[A-Za-z0-9]{2,}", text)) >= 2


def guess_type(text: str, locale: str) -> str:
    rules = (
        ("修复", "fix", ("修复", "闪退", "崩溃", "报错", "bug", "crash", "fix")),
        ("优化", "perf", ("优化", "卡顿", "性能", "perf", "slow", "lag")),
        ("发布", "release", ("发布", "打包", "上传", "release")),
        ("设计", "design", ("设计", "圆角", "布局", "配色", "design", "layout")),
        ("文档", "docs", ("文档", "readme", "docs")),
        ("研究", "research", ("研究", "逆向", "reverse")),
        ("功能", "feat", ("功能", "新增", "添加", "开关", "feat", "feature")),
    )
    low = (text or "").lower()
    for zh, en, keys in rules:
        for key in keys:
            if re.search(r"[\u4e00-\u9fff]", key):
                hit = key in low
            else:
                hit = re.search(rf"(?<![a-z0-9]){re.escape(key)}(?![a-z0-9])", low) is not None
            if hit:
                return en if locale == "en" else zh
    return "explore" if locale == "en" else "探索"


def strip_leading_type(topic: str, locale: str) -> tuple[str, str | None]:
    types = TYPES_EN if locale == "en" else TYPES_ZH
    for cand in types:
        if not topic.lower().startswith(cand.lower()):
            continue
        rest = topic[len(cand) :].lstrip(" \t：:|-｜")
        if rest:
            return rest, cand
    return topic, None


def clean_text(text: str) -> str:
    text = _FENCE.sub(" ", text or "")
    text = _SECRET.sub(" ", text)
    text = re.sub(r"https?://\S+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def condense(text: str, locale: str) -> str:
    text = clean_text(text)
    if not text:
        return ""
    clause = re.split(r"[？?。！!\n，,；;]", text, maxsplit=1)[0].strip(" \t-—:：")
    if locale == "zh":
        clause = clause[:18].rstrip()
    else:
        words = re.findall(r"[A-Za-z0-9][\w.+-]*", clause)
        clause = " ".join(words[:6])
    return clause.strip()


def build(day: str, locale: str, typ: str, topic: str) -> str | None:
    sep = " | " if locale == "en" else "｜"
    built = f"{day}{sep}{typ}{sep}{topic.strip()}"
    return built if title_ok(built, locale) else None


def propose(payload: dict, cfg: dict | None = None) -> dict:
    cfg = cfg or load_config()
    locale = cfg["locale"]
    tz = ZoneInfo(cfg.get("timezone") or "Asia/Shanghai")
    at_ms = payload.get("atMs")
    if isinstance(at_ms, (int, float)) and at_ms > 0:
        day = datetime.fromtimestamp(at_ms / 1000, tz).strftime("%m%d")
    else:
        day = datetime.now(tz).strftime("%m%d")
    title = (payload.get("title") or "").strip()
    if title_ok(title, locale):
        return {"title": None, "reason": "formatted"}
    if title_is_clear(title):
        topic, stripped = strip_leading_type(title, locale)
        typ = stripped or guess_type(title, locale)
        built = build(day, locale, typ, topic)
        if built:
            return {"title": built, "reason": "wrapped"}
    user = payload.get("user") or ""
    assistant = payload.get("assistant") or ""
    if not user and not assistant:
        return {"title": None, "reason": "need-body"}
    blob = f"{user}\n{assistant}\n{title}"
    topic = condense(user, locale) or condense(assistant, locale)
    if not topic or not title_is_clear(topic):
        return {"title": None, "reason": "unclear"}
    built = build(day, locale, guess_type(blob, locale), topic)
    if not built:
        return {"title": None, "reason": "unclear"}
    return {"title": built, "reason": "from-body"}


def main() -> None:
    raw = sys.stdin.read()
    payload = json.loads(raw) if raw.strip() else {}
    json.dump(propose(payload), sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
