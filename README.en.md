# ChatStamp

Turn messy agent chat names into scannable `date | type | topic` titles.

Open source: [github.com/iosrxwy/ChatStamp](https://github.com/iosrxwy/ChatStamp)　Twitter: [@iosrxwy](https://x.com/iosrxwy)　Telegram: [t.me/iosrxwy](https://t.me/iosrxwy/)

[中文](README.md)

Dark:

<p align="center">
  <img src="docs/hero-en-dark.png" alt="Dark: messy titles on the left, same chats renamed on the right" width="920">
</p>

Light:

<p align="center">
  <img src="docs/hero-en-light.png" alt="Light: messy titles on the left, same chats renamed on the right" width="920">
</p>

```
0904 | fix | inject crash     # locale=en
0904｜修复｜注入闪退          # locale=zh
```

Local skill, no cloud API. Any client that loads a local `skills` directory can use it: Cursor, Claude Code, Codex, Grok, Orca, Gemini, and others.

**Title language follows the user, not each transcript.** `locale=en` keeps every title in English, even if a chat is in Chinese.

---

## Orca plugin

The directory plugin is separate from the local skill above. On Orca 1.4.279 or newer it renames a session when the turn finishes, including when Antigravity stays in `working`, to `MMDD | type | topic`.

```bash
orca plugin install iosrxwy/ChatStamp
```

Store page: <https://orca.dev/plugins/iosrxwy/ChatStamp>. Approve access once after install. The command “ChatStamp: 整理当前工作区” stamps only the active workspace, at most 40 sessions.

Renames go through Orca’s CLI. `orca agent list` and `orca agent read` read the session, and `orca chat rename` sets the chat name. A terminal session also uses `orca terminal list` and `orca terminal rename`. The plugin does not write Grok `summary.json` or any other client’s session store.

`orca agent read --limit 100` returns only the newest 100 entries. When the opening user message falls outside those 100, the plugin opens Orca’s private database `agent-session-domain.db` read-only and reads that session’s earliest user messages to build the title. The SQLite connection uses `mode=ro`, does not write, and does not create the file when it is missing. The file lives in Orca’s user-data directory: `ORCA_USER_DATA_PATH` when set, otherwise `~/Library/Application Support/orca` on macOS, `$XDG_CONFIG_HOME/orca` (or `~/.config/orca`) on Linux, and `%APPDATA%\orca` on Windows. This direct read goes away once a CLI or Host API can return opening messages.

The last title this plugin wrote is stored in its own `storage:own` (key `stamps`) and is removed when the plugin is uninstalled. A record left at `~/.config/chat-stamp/orca-plugin-stamps.json` by 1.8.2 or earlier is copied into `storage:own` the first time the plugin reads its storage, and that old file is then deleted. The skill’s `~/.config/chat-stamp/config.json` stays.

---

## One-line install

Needs `git`, `python3` 3.9+, macOS or Linux.

English titles:

```bash
curl -fsSL https://raw.githubusercontent.com/iosrxwy/ChatStamp/main/scripts/bootstrap.sh | bash -s -- --locale en --timezone America/Los_Angeles
```

Chinese titles:

```bash
curl -fsSL https://raw.githubusercontent.com/iosrxwy/ChatStamp/main/scripts/bootstrap.sh | bash -s -- --locale zh
```

Date source: `--date-source updated` (last message, default) or `--date-source created`. A Cursor `stop` hook is merged by default; pass `--no-hooks` to skip. Existing Orca / rtk entries are left in place.

The installer clones to `~/.local/share/ChatStamp`, writes `~/.config/chat-stamp/config.json`, and links into each host `skills` folder that exists (including Orca’s isolated home, Grok, Gemini, and others).

---

## Created date vs last-updated date

The `MMDD` prefix has **one global source**. It does not change per chat.

| Value | Reads | Use when |
|-------|--------|----------|
| `updated` (default) | last message / last update | scan by “what I touched last” |
| `created` | conversation created time | archive by “the day I opened it” |

Pick it at install, say it to the agent once, or run `init` again. All three write `dateSource` in `~/.config/chat-stamp/config.json`.

```bash
./scripts/install.sh --date-source updated --locale en
./scripts/install.sh --date-source created --locale en
```

---

## Manual trigger (when it does not run by itself)

The Cursor `stop` hook (on by default) sends one short `/tu` followup so the model can `rename_chat`. Writing SQLite alone does not update the live sidebar. If you installed with `--no-hooks`, or want to rename other chats, trigger it yourself:

Short slash tokens (do not type a long sentence):

| Token | What it changes | Date in the title |
|-------|------------------|-------------------|
| `/tu` | this chat only | last updated time (today if you are still in it) |
| `/tc` | this chat only | created time (the day you opened it) |
| `/au` | all chats | each chat's own last-updated time |
| `/ac` | all chats | each chat's own created time |

CLI:

```bash
python3 scripts/chat_stamp.py export --host auto --out /tmp/chats.json
# write [{"id":"...","title":"0904 | fix | inject crash"}]
python3 scripts/chat_stamp.py apply --map /tmp/map.json
```

Cursor current window: call `rename_chat`, then `apply`, so the sidebar and the opened composer stay in sync. `apply` writes Cursor's SQLite directly; run it while Cursor is idle.

`--locale en` installs English slash-menu hints (`/tu` = this chat, last updated; `/au` = all chats, last updated). The Cursor stop hook is on by default and sends one short followup per unformatted chat. Pass `--no-hooks` to skip.

If the existing title is clear, wrap it. If not, or if the language does not match locale, read the user messages plus the assistant wrap-up with code removed. `/au` `/ac` read `~/.cursor/skills/chat-stamp/SKILL.md` and batch-apply. Export includes `titleClear`, `snippet`, and `userSnippet`. Cursor FTS `body` has no role markers, so `userSnippet` may include both sides.

`locale=en` types: feat, design, fix, perf, release, explore, docs, research.

If the theme is unclear, keep the original title. Empty chats are archived. Titles only — no project move, pin, or body edits.

---

## Hook (on by default)

```bash
./scripts/install.sh --locale en            # merges the Cursor stop hook
./scripts/install.sh --locale en --no-hooks # skip it
```

Merges into existing config without replacing other entries:

- **Cursor**: `stop` in `~/.cursor/hooks.json`. One short followup + `rename_chat`, at most once. SQLite writes do not stick on the live sidebar.
- **Claude Code**: when `~/.claude` exists, `Stop` in `~/.claude/settings.json`. Skipped when the id is a Cursor composer. Otherwise silent wrap or one `block`.
- **Codex**: `SessionEnd` is too short; it only records the id. `~/.codex/hooks.json` is not touched.

See [hooks/README.md](hooks/README.md).

---

## Manual install

```bash
git clone https://github.com/iosrxwy/ChatStamp.git
cd ChatStamp
./scripts/install.sh --date-source updated --locale en
```

Or download the GitHub ZIP, unzip, and run the same `install.sh`. Without `.git` you re-download to update.

Only one host: run `install.sh`, then delete the symlinks you do not want, e.g. `rm -f ~/.claude/skills/chat-stamp ~/.codex/skills/chat-stamp ~/.agents/skills/chat-stamp`.

No script at all:

```bash
mkdir -p ~/.cursor/skills
ln -s /path/to/chat-stamp ~/.cursor/skills/chat-stamp
python3 /path/to/chat-stamp/scripts/chat_stamp.py init --date-source updated --locale en
```

Project-level: link into `.cursor/skills/chat-stamp` or `.claude/skills/chat-stamp` inside the repo.

Cursor data is found on macOS (`~/Library/Application Support/Cursor`), Linux (`~/.config/Cursor`) and Windows (`%APPDATA%\Cursor`); set `CURSOR_USER_DATA` for a custom location.

---

## Update / uninstall

```bash
git -C ~/.local/share/ChatStamp pull --ff-only          # update; symlinks stay
~/.local/share/ChatStamp/scripts/uninstall.sh           # remove skill symlinks, keep config
~/.local/share/ChatStamp/scripts/uninstall.sh --purge   # also remove ~/.config/chat-stamp
```

Hook entries stay in `hooks.json` / `settings.json`; remove them by hand. Delete the checkout yourself.

---

## Safety

- Does not change workspace, pin, sort, or message bodies.
- Does not put secrets from transcripts into titles.
- Scripts do not upload chats.

## Inspiration

Layout idea from [AgiRay1015](https://x.com/AgiRay1015/status/2095323635603116234): messy names on the left, `date | type | topic` on the right. The images here are our own IDE mockups, not the original screenshot.

## License

MIT
