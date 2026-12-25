# QuotaKeys

A Claude Code plugin that shows your 5-hour and weekly limits on the OLED of a SteelSeries Apex Pro keyboard.

![The OLED showing the 5-hour limit at 58% and the weekly limit at 31%](docs/preview.png)

## Requirements

- Windows
- SteelSeries Apex Pro with USB ID `1038:1610`. Other models are not supported.
- Claude Code 2.1.287 or later
- A Claude subscription. Without one, Claude Code reports no limits and the display shows `--`.

You need neither SteelSeries GG nor an extra driver. If GG is running, don't let it draw on the OLED at the same time.

## Install

```powershell
claude plugin marketplace add yJulian/quotakeys
claude plugin install quotakeys@quotakeys
```

Then start a new Claude Code session.

To install from a local clone, run this in the cloned folder instead of the first command:

```powershell
claude plugin marketplace add .
```

## What it shows

There is one row for the 5-hour limit and one for the weekly limit. Each has:

- the time left until the reset
- the percentage used, as a number and as a bar
- a marker in the bar for where even usage would have you by now. If the bar reaches past it, you are on course to hit the limit before the reset.

From 90% on, the row is inverted. The OLED is cleared when your last Claude Code session ends.

## Commands

- `/oled` shows whether the keyboard is connected, and the latest values. It also gives your pace: `+18` means you have used 18 percentage points more than even usage would have by now, `-15` means 15 points less.
- `/oled test` shows a checkerboard for 15 seconds.

## How it works

Claude Code passes the current limits to the plugin through its `session.measure` event. All sessions keep them in one shared store, so only one session at a time writes to the keyboard.

A PowerShell script finds the keyboard's vendor HID interface and sends the image as a feature report: command `0x61`, followed by 640 bytes for 128 x 40 pixels.

The plugin reads no credentials and makes no network requests.

## Limitations

- New values arrive with each response in a local session. Usage from cloud sessions or claude.ai shows up only after that.
- If Claude Code is killed, for example from Task Manager, the last image stays on the OLED.

## Development

```powershell
claude plugin validate .
claude plugin validate .\plugin
claude plugin test .\plugin
```

- `plugin/hooks/register.js`: Claude Code events, state shared by all sessions, the `/oled` command
- `plugin/hooks/draw.js`: draws the image
- `plugin/scripts/oled.ps1`: writes the image to the keyboard over USB HID
- `plugin/tests/quotakeys.test.ts`: tests

## License

[MIT](LICENSE)

QuotaKeys is not affiliated with SteelSeries or Anthropic.
