# GreenUtilityLog — Home Assistant integration

Sends your meter reading to GreenUtilityLog automatically, so you never photograph the
meter again. Home Assistant already reads your meter — whatever your country uses
(DSMR/P1, HAN, Tibber, an optical head) — and this forwards that number on a timer.

## Install via HACS

1. HACS → ⋮ → **Custom repositories** → add
   `https://github.com/GreenUtilityLog/GreenUtilityLog` as an **Integration**.
2. Install **GreenUtilityLog**, then restart Home Assistant.
3. **Settings → Devices & services → Add integration → GreenUtilityLog**.

## Set it up

1. In the app, do **one photo submission** first — that sets your meter's starting
   point. Automatic readings can't pay out without it.
2. In the app: **Meter → Have a meter reader (P1, Home Assistant…)? → Set up or change your reader → “Get my device
   token”**. Copy it.
3. In the integration dialog: paste the token, pick the sensor holding your
   **cumulative kWh** (the value that keeps counting up — not current power), and
   choose how often to send.

That's it. The first reading goes out as soon as Home Assistant has started (straight
away when you add the integration). In the app, the **Automatic reading** panel
under **Meter** then says **Connected — … kWh received**. It is paid automatically when
it arrives (at most once a day), and the panel's **Timeline** shows **Paid +… B3TR** —
nothing to tap.

A push that fails (the meter sensor not up yet after a restart, the server
unreachable) is tried again after 15 minutes, up to four times, instead of a whole
interval later.

A reading that arrives while the server still waits (it pays one reading a day) is
kept, and the server answers when the next one can be paid. The integration sends
the next reading a minute after that, instead of a whole interval (12 hours) later.
The diagnostic sensor shows that moment as `next_push`.

## What you get

- A diagnostic sensor **Last sent reading** — the last value successfully sent, with
  the timestamp and any error as attributes. If something breaks, it shows here.
- A service **`greenutilitylog.push_now`** to send immediately instead of waiting for
  the next interval. Useful right after setup. It sends for every GreenUtilityLog
  entry, or only for the one given as `config_entry_id`.

Needs Home Assistant 2024.12 or newer.

## Options

Change the meter entity, interval, token or server address any time via
**Configure** on the integration — no reinstall.

## Troubleshooting

| Attribute `last_error` says | What to do |
|---|---|
| `entity … not found` | The sensor was renamed or removed — pick it again under Configure. |
| `… is unavailable` | Normal during a restart; it is tried again 15 minutes later. |
| `server said 401` | Wrong or revoked token — get a fresh one in the app. |
| `submit one photo reading first` | You skipped the baseline. Do one photo submission in the app. |

Full guide: <https://greenutilitylog.github.io/GreenUtilityLog/guide.html>
