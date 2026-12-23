"""Constants for the GreenUtilityLog integration."""

from logging import Logger, getLogger

LOGGER: Logger = getLogger(__package__)

DOMAIN = "greenutilitylog"

# Config keys
CONF_TOKEN = "token"
CONF_SOURCE_ENTITY = "source_entity"
CONF_INTERVAL = "interval_minutes"
CONF_INGEST_URL = "ingest_url"

# The public reward backend. Only changed by someone running their own instance.
DEFAULT_INGEST_URL = "https://greenutilitylog-rewards.onrender.com/meter-ingest"
# Server addresses this integration has shipped as its default. An entry that holds one
# of them was set up with the default left alone, and follows the current default; when
# DEFAULT_INGEST_URL moves, add the old value here.
SHIPPED_DEFAULT_INGEST_URLS = frozenset({DEFAULT_INGEST_URL})


def resolve_ingest_url(stored: str | None) -> str:
    """The address to push to: the current default unless the user set another."""
    url = str(stored or "").strip()
    return DEFAULT_INGEST_URL if not url or url in SHIPPED_DEFAULT_INGEST_URLS else url

# Twelve hours, not one. A reading can only be claimed once per COOLDOWN_MS (20h)
# and /meter-ingest keeps only the newest value, so 23 of 24 hourly pushes are
# discarded. Two a day still leaves a wide margin against the 48h staleness rule,
# and it lets a free-tier backend sleep instead of being woken every hour.
DEFAULT_INTERVAL_MINUTES = 720
MIN_INTERVAL_MINUTES = 5

# A push waits up to 90 s (a sleeping backend takes 30-60 s to wake) and is tried
# three times, 20 s apart, when the failure is one that passes on its own.
PUSH_TIMEOUT_SECONDS = 90
PUSH_TRIES = 3
PUSH_RETRY_WAIT_SECONDS = 20

# A timed push that still failed (the meter entity not there yet after a restart, the
# server down) is tried again after 15 minutes instead of a whole interval later, up
# to four times. Not more: a revoked token would otherwise be sent every quarter hour.
FAILED_PUSH_RETRY_MINUTES = 15
FAILED_PUSH_RETRIES = 4

# After a reading the server couldn't pay yet (it came during the wait), it says when
# one can be paid (nextAt). The next push goes a minute after that when it comes
# before the next interval, as the bridge does (#272); otherwise a payout that only
# needed the meter's next reading waited up to 12 hours.
NEXT_MARGIN_SECONDS = 60

SERVICE_PUSH_NOW = "push_now"
ATTR_CONFIG_ENTRY_ID = "config_entry_id"

# Energy units Home Assistant can show a sensor in, as a factor to kWh; anything
# else is refused at push time (the display unit can be changed after setup).
UNIT_TO_KWH = {"kWh": 1.0, "Wh": 0.001, "MWh": 1000.0}
# A source sensor that hasn't reported for this long is a reader gone quiet; its
# last value is not pushed as a fresh reading.
STALE_AFTER_HOURS = 6
