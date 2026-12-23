"""Logic tests for the Home Assistant integration.

These deliberately don't spin up a Home Assistant instance. The full HA test harness
(pytest-homeassistant-custom-component) can't be installed everywhere — several of its
dev dependencies don't build on older Pythons — and a test suite nobody can run is
worth nothing. So these drive the two pieces that actually carry risk, against a
minimal stand-in for `hass`:

  * the setup validation, which is what stops a misconfiguration from failing
    silently once an hour, forever;
  * the push loop, which must send the right number and must never raise into HA.

What they do NOT cover: whether HACS accepts the repository, and whether the config
flow renders correctly in the UI. Those need a real install.
"""

from __future__ import annotations

import asyncio
import sys
import types
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from custom_components.greenutilitylog import GreenUtilityLogPusher  # noqa: E402
from custom_components.greenutilitylog.config_flow import _validate  # noqa: E402
from custom_components.greenutilitylog.const import (  # noqa: E402
    CONF_INGEST_URL,
    CONF_INTERVAL,
    CONF_SOURCE_ENTITY,
    CONF_TOKEN,
)

METER = "sensor.meter_total"
INGEST = "https://example.invalid/meter-ingest"


class FakeState:
    def __init__(self, state, unit="kWh", state_class="total_increasing"):
        self.state = state
        self.attributes = {}
        if unit:
            self.attributes["unit_of_measurement"] = unit
        if state_class:
            self.attributes["state_class"] = state_class


class FakeHass:
    """Just enough of `hass` for the code under test: a state lookup."""

    def __init__(self, states: dict[str, FakeState] | None = None):
        self._states = states or {}
        self.states = types.SimpleNamespace(get=self._states.get)


class FakeEntry:
    def __init__(self, data, options=None):
        self.data = data
        self.options = options or {}


def _entry(**over):
    return FakeEntry({
        CONF_TOKEN: "tok-123",
        CONF_SOURCE_ENTITY: METER,
        CONF_INTERVAL: 60,
        CONF_INGEST_URL: INGEST,
        **over,
    })


def _session(status=200, body="{}", raises=None):
    """Stand-in aiohttp session that records the POST it was handed."""
    resp = MagicMock()
    resp.status = status
    resp.text = AsyncMock(return_value=body)
    ctx = MagicMock()
    ctx.__aenter__ = AsyncMock(return_value=resp)
    ctx.__aexit__ = AsyncMock(return_value=False)
    session = MagicMock()
    session.post = MagicMock(side_effect=raises) if raises else MagicMock(return_value=ctx)
    return session


async def _push(hass, entry, session):
    pusher = GreenUtilityLogPusher(hass, entry)
    with patch(
        "custom_components.greenutilitylog.async_get_clientsession", return_value=session
    ):
        await pusher.async_push()
    return pusher


# ── validation ───────────────────────────────────────────────────────────────

def test_valid_setup_has_no_errors():
    hass = FakeHass({METER: FakeState("8421.3")})
    assert _validate(hass, {CONF_TOKEN: "abc", CONF_SOURCE_ENTITY: METER}) == {}


def test_blank_token_is_caught():
    hass = FakeHass({METER: FakeState("8421.3")})
    errors = _validate(hass, {CONF_TOKEN: "   ", CONF_SOURCE_ENTITY: METER})
    assert errors[CONF_TOKEN] == "token_required"


def test_missing_entity_is_caught():
    errors = _validate(FakeHass(), {CONF_TOKEN: "abc", CONF_SOURCE_ENTITY: "sensor.nope"})
    assert errors[CONF_SOURCE_ENTITY] == "entity_not_found"


def test_unavailable_entity_is_caught():
    hass = FakeHass({METER: FakeState("unavailable")})
    errors = _validate(hass, {CONF_TOKEN: "abc", CONF_SOURCE_ENTITY: METER})
    assert errors[CONF_SOURCE_ENTITY] == "entity_not_numeric"


def test_watts_instead_of_kwh_is_caught():
    """The classic mistake: picking 'current power' instead of the meter total."""
    hass = FakeHass({METER: FakeState("412", unit="W")})
    errors = _validate(hass, {CONF_TOKEN: "abc", CONF_SOURCE_ENTITY: METER})
    assert errors[CONF_SOURCE_ENTITY] == "entity_not_kwh"


@pytest.mark.parametrize("state_class", ["total", "measurement"])
def test_resetting_kwh_sensor_is_caught(state_class):
    """Opower's `elec_usage_to_date` shape: kWh, device_class energy — and it zeroes
    every billing period. It passes every other check, so only state_class catches it."""
    hass = FakeHass({METER: FakeState("312.5", state_class=state_class)})
    errors = _validate(hass, {CONF_TOKEN: "abc", CONF_SOURCE_ENTITY: METER})
    assert errors[CONF_SOURCE_ENTITY] == "entity_not_cumulative"


def test_missing_state_class_is_still_accepted():
    """Plenty of good meter sensors set no state_class; don't lock them out."""
    hass = FakeHass({METER: FakeState("8421.3", state_class=None)})
    assert _validate(hass, {CONF_TOKEN: "abc", CONF_SOURCE_ENTITY: METER}) == {}


# ── pushing ──────────────────────────────────────────────────────────────────

def test_sends_reading_and_token_to_the_right_url():
    hass = FakeHass({METER: FakeState("8421.3")})
    session = _session()
    pusher = asyncio.run(_push(hass, _entry(), session))

    assert session.post.call_args[0][0] == INGEST
    assert session.post.call_args[1]["json"] == {"token": "tok-123", "reading": 8421.3}
    assert pusher.last_reading == 8421.3
    assert pusher.last_error is None
    assert pusher.last_success is not None


def test_options_override_the_original_data():
    """Editing options must actually change what gets sent."""
    entry = _entry()
    entry.options = {CONF_TOKEN: "new-token"}
    session = _session()
    asyncio.run(_push(FakeHass({METER: FakeState("100.0")}), entry, session))
    assert session.post.call_args[1]["json"]["token"] == "new-token"


@pytest.mark.parametrize("state", ["unavailable", "unknown", ""])
def test_no_push_when_the_meter_has_no_value(state):
    """Normal during a restart — skip quietly rather than send a bogus number."""
    session = _session()
    pusher = asyncio.run(_push(FakeHass({METER: FakeState(state)}), _entry(), session))
    session.post.assert_not_called()
    assert pusher.last_reading is None


def test_no_push_when_the_entity_is_gone():
    session = _session()
    pusher = asyncio.run(_push(FakeHass(), _entry(), session))
    session.post.assert_not_called()
    assert "not found" in pusher.last_error


def test_non_numeric_state_is_not_sent():
    session = _session()
    pusher = asyncio.run(_push(FakeHass({METER: FakeState("kaput")}), _entry(), session))
    session.post.assert_not_called()
    assert "not a number" in pusher.last_error


def test_server_rejection_is_recorded_not_raised():
    session = _session(status=401, body="unknown device token")
    pusher = asyncio.run(_push(FakeHass({METER: FakeState("8421.3")}), _entry(), session))
    assert pusher.last_reading is None          # a rejected push is not a success
    assert "401" in pusher.last_error
    assert "unknown device token" in pusher.last_error


def test_network_failure_is_recorded_not_raised():
    session = _session(raises=OSError("network down"))
    pusher = asyncio.run(_push(FakeHass({METER: FakeState("8421.3")}), _entry(), session))
    assert pusher.last_reading is None
    assert "network down" in pusher.last_error


# ── notifying the sensor ─────────────────────────────────────────────────────

def test_listener_is_called_on_success_and_on_failure():
    """The diagnostic sensor only stays honest if every push path notifies it."""
    calls = []
    hass = FakeHass({METER: FakeState("8421.3")})
    pusher = GreenUtilityLogPusher(hass, _entry())
    pusher.add_listener(lambda: calls.append(pusher.last_error))

    async def run():
        for session in (_session(), _session(status=500), _session(raises=OSError("down"))):
            with patch(
                "custom_components.greenutilitylog.async_get_clientsession",
                return_value=session,
            ):
                await pusher.async_push()

    asyncio.run(run())
    assert len(calls) == 3
    assert calls[0] is None and calls[1] is not None and calls[2] is not None


def test_listener_is_called_even_when_nothing_is_sent():
    """A meter that went unavailable must show up in the UI, not just stop updating."""
    calls = []
    pusher = GreenUtilityLogPusher(FakeHass({METER: FakeState("unavailable")}), _entry())
    pusher.add_listener(lambda: calls.append(1))
    with patch(
        "custom_components.greenutilitylog.async_get_clientsession", return_value=_session()
    ):
        asyncio.run(pusher.async_push())
    assert calls == [1]


def test_removing_a_listener_stops_the_callbacks():
    """Entities are removed on reload; a leaked listener writes state to a dead entity."""
    calls = []
    pusher = GreenUtilityLogPusher(FakeHass({METER: FakeState("1.0")}), _entry())
    remove = pusher.add_listener(lambda: calls.append(1))
    remove()
    with patch(
        "custom_components.greenutilitylog.async_get_clientsession", return_value=_session()
    ):
        asyncio.run(pusher.async_push())
    assert calls == []


def test_one_broken_listener_does_not_stop_the_others():
    calls = []
    pusher = GreenUtilityLogPusher(FakeHass({METER: FakeState("1.0")}), _entry())
    pusher.add_listener(lambda: (_ for _ in ()).throw(RuntimeError("boom")))
    pusher.add_listener(lambda: calls.append(1))
    with patch(
        "custom_components.greenutilitylog.async_get_clientsession", return_value=_session()
    ):
        asyncio.run(pusher.async_push())
    assert calls == [1]


def test_a_later_success_clears_an_earlier_error():
    hass = FakeHass({METER: FakeState("8421.3")})
    entry = _entry()
    pusher = GreenUtilityLogPusher(hass, entry)

    async def run():
        with patch(
            "custom_components.greenutilitylog.async_get_clientsession",
            return_value=_session(status=500),
        ):
            await pusher.async_push()
        assert pusher.last_error is not None
        with patch(
            "custom_components.greenutilitylog.async_get_clientsession",
            return_value=_session(),
        ):
            await pusher.async_push()

    asyncio.run(run())
    assert pusher.last_error is None
    assert pusher.last_reading == 8421.3


# ── a backend that is still waking up ────────────────────────────────────────

def _sequence(*steps):
    """A session whose successive POSTs answer with these statuses / raise these."""
    session = MagicMock()
    ctxs = []
    for step in steps:
        if isinstance(step, BaseException):
            ctxs.append(step)
            continue
        resp = MagicMock()
        resp.status = step
        resp.text = AsyncMock(return_value="{}")
        ctx = MagicMock()
        ctx.__aenter__ = AsyncMock(return_value=resp)
        ctx.__aexit__ = AsyncMock(return_value=False)
        ctxs.append(ctx)
    session.post = MagicMock(side_effect=ctxs)
    return session


def test_a_waking_backend_is_tried_again_and_then_succeeds():
    session = _sequence(503, TimeoutError(), 200)
    pusher = asyncio.run(_push(FakeHass({METER: FakeState("8421.3")}), _entry(), session))
    assert session.post.call_count == 3
    assert pusher.last_error is None
    assert pusher.last_reading == 8421.3


def test_a_refused_token_is_not_retried():
    session = _sequence(401, 200)
    pusher = asyncio.run(_push(FakeHass({METER: FakeState("8421.3")}), _entry(), session))
    assert session.post.call_count == 1
    assert "401" in pusher.last_error


def test_a_timeout_is_named_on_the_sensor():
    """str(TimeoutError()) is empty — the sensor used to show no error at all."""
    session = _sequence(TimeoutError(), TimeoutError(), TimeoutError())
    pusher = asyncio.run(_push(FakeHass({METER: FakeState("8421.3")}), _entry(), session))
    assert session.post.call_count == 3
    assert "TimeoutError" in pusher.last_error


def test_the_timeout_allows_a_cold_start():
    session = _session()
    asyncio.run(_push(FakeHass({METER: FakeState("8421.3")}), _entry(), session))
    assert session.post.call_args[1]["timeout"].total >= 90


# ── what is pushed: unit, freshness, plausibility ────────────────────────────

@pytest.mark.parametrize("state,unit,sent", [("8421300", "Wh", 8421.3), ("8.4213", "MWh", 8421.3), ("8421.3", "kWh", 8421.3)])
def test_a_changed_display_unit_is_converted_to_kwh(state, unit, sent):
    """HA lets the display unit be changed after setup; the server only knows kWh."""
    session = _session()
    asyncio.run(_push(FakeHass({METER: FakeState(state, unit=unit)}), _entry(), session))
    assert session.post.call_args[1]["json"]["reading"] == sent


def test_a_non_energy_unit_is_not_sent():
    session = _session()
    pusher = asyncio.run(_push(FakeHass({METER: FakeState("412", unit="W")}), _entry(), session))
    session.post.assert_not_called()
    assert "not kWh" in pusher.last_error


@pytest.mark.parametrize("state", ["0", "-5", "nan", "inf"])
def test_zero_negative_or_non_finite_is_not_sent(state):
    """A reader that just restarted reports 0; sent, it replaced the good reading."""
    session = _session()
    pusher = asyncio.run(_push(FakeHass({METER: FakeState(state)}), _entry(), session))
    session.post.assert_not_called()
    assert "not a meter total" in pusher.last_error


def test_a_reader_gone_quiet_is_not_pushed_as_fresh():
    import datetime as _dt
    stale = FakeState("8421.3")
    stale.last_reported = _dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(hours=7)
    session = _session()
    pusher = asyncio.run(_push(FakeHass({METER: stale}), _entry(), session))
    session.post.assert_not_called()
    assert "hasn't reported" in pusher.last_error

    fresh = FakeState("8421.3")
    fresh.last_reported = _dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(minutes=5)
    session = _session()
    asyncio.run(_push(FakeHass({METER: fresh}), _entry(), session))
    session.post.assert_called_once()


@pytest.mark.parametrize("url,ok", [
    ("https://example.org/meter-ingest", True),
    ("http://example.org/meter-ingest", False),
    ("http://localhost:8787/meter-ingest", True),
    ("ftp://example.org/x", False),
])
def test_the_server_address_must_be_https(url, ok):
    """The token travels with every push; over plain http it can be read on the way."""
    hass = FakeHass({METER: FakeState("8421.3")})
    errors = _validate(hass, {CONF_TOKEN: "abc", CONF_SOURCE_ENTITY: METER, CONF_INGEST_URL: url})
    assert (CONF_INGEST_URL not in errors) == ok


# ── found in the November review ─────────────────────────────────────────────

@pytest.mark.parametrize("unit", ["Wh", "MWh"])
def test_a_meter_sensor_in_wh_or_mwh_can_be_picked(unit):
    """Pushing converts these to kWh, so setup must not refuse them."""
    hass = FakeHass({METER: FakeState("8421300", unit=unit)})
    assert _validate(hass, {CONF_TOKEN: "abc", CONF_SOURCE_ENTITY: METER}) == {}


def test_the_default_server_is_not_stored_and_the_token_is_trimmed():
    from custom_components.greenutilitylog.config_flow import _clean
    from custom_components.greenutilitylog.const import DEFAULT_INGEST_URL

    out = _clean({CONF_TOKEN: "  tok-123 \n", CONF_SOURCE_ENTITY: METER, CONF_INTERVAL: 60.0, CONF_INGEST_URL: DEFAULT_INGEST_URL})
    assert out[CONF_TOKEN] == "tok-123"
    assert out[CONF_INGEST_URL] == "", "left as the default, so the entry follows a server move"
    assert out[CONF_INTERVAL] == 60
    own = _clean({CONF_TOKEN: "t", CONF_SOURCE_ENTITY: METER, CONF_INTERVAL: 60, CONF_INGEST_URL: " https://my.server/meter-ingest "})
    assert own[CONF_INGEST_URL] == "https://my.server/meter-ingest"


def test_an_entry_that_stored_the_old_default_follows_the_current_one():
    from custom_components.greenutilitylog.const import DEFAULT_INGEST_URL, resolve_ingest_url

    assert resolve_ingest_url("") == DEFAULT_INGEST_URL
    assert resolve_ingest_url(None) == DEFAULT_INGEST_URL
    assert resolve_ingest_url(DEFAULT_INGEST_URL) == DEFAULT_INGEST_URL
    assert resolve_ingest_url("https://my.server/meter-ingest") == "https://my.server/meter-ingest"


def test_an_empty_server_address_pushes_to_the_default():
    from custom_components.greenutilitylog.const import DEFAULT_INGEST_URL

    hass = FakeHass({METER: FakeState("8421.3")})
    session = _session()
    asyncio.run(_push(hass, _entry(**{CONF_INGEST_URL: ""}), session))
    assert session.post.call_args[0][0] == DEFAULT_INGEST_URL


def test_a_token_with_spaces_around_it_is_sent_trimmed():
    hass = FakeHass({METER: FakeState("8421.3")})
    session = _session()
    asyncio.run(_push(hass, _entry(**{CONF_TOKEN: " tok-123\n"}), session))
    assert session.post.call_args[1]["json"]["token"] == "tok-123"


# ── the next push at the server's nextAt ─────────────────────────────────────
# After a reading in the wait the server says when one can be paid (nextAt). The
# next push used to come only with the interval (12 h by default), so a payout
# that only needed the meter's next reading waited half a day.

import time  # noqa: E402

from custom_components.greenutilitylog import _next_at_of  # noqa: E402
from custom_components.greenutilitylog.const import NEXT_MARGIN_SECONDS  # noqa: E402


class _Later:
    """Records async_call_later instead of starting a timer."""

    def __init__(self):
        self.calls = []
        self.cancelled = 0

    def __call__(self, hass, delay, job):
        self.calls.append((delay, job))

        def _cancel():
            self.cancelled += 1

        return _cancel


@pytest.fixture
def later(monkeypatch):
    rec = _Later()
    monkeypatch.setattr(sys.modules["homeassistant.helpers.event"], "async_call_later", rec, raising=False)

    class _Job:
        def __init__(self, target, name=None, cancel_on_shutdown=None):
            self.target = target
            self.cancel_on_shutdown = cancel_on_shutdown

    monkeypatch.setattr(sys.modules["homeassistant.core"], "HassJob", _Job, raising=False)
    return rec


import json  # noqa: E402


def _answer(next_in_seconds):
    return json.dumps({"ok": True, "nextAt": int((time.time() + next_in_seconds) * 1000)})


def test_a_reading_in_the_wait_sends_the_next_one_at_next_at(later):
    """Two hours to nextAt, a 12-hour interval: the next push comes a minute after nextAt."""
    pusher = asyncio.run(_push(FakeHass({METER: FakeState("8421.3")}), _entry(**{CONF_INTERVAL: 720}), _session(body=_answer(2 * 3600))))
    assert pusher.last_error is None
    assert len(later.calls) == 1
    delay, job = later.calls[0]
    assert abs(delay - (2 * 3600 + NEXT_MARGIN_SECONDS)) < 5
    assert job.cancel_on_shutdown is True
    assert pusher.next_push_at is not None


def test_the_extra_push_really_pushes(later):
    hass = FakeHass({METER: FakeState("8421.3")})
    pusher = GreenUtilityLogPusher(hass, _entry(**{CONF_INTERVAL: 720}))
    session = _session(body=_answer(3600))
    with patch("custom_components.greenutilitylog.async_get_clientsession", return_value=session):
        asyncio.run(pusher.async_push())
        _, job = later.calls[0]
        asyncio.run(job.target())
    assert session.post.call_count == 2
    assert pusher.next_push_at is not None, "the second answer named nextAt again"


def test_a_paid_reading_leaves_it_to_the_interval(later):
    """Paid now: nextAt is the next day, after the 12-hour interval — no extra push."""
    asyncio.run(_push(FakeHass({METER: FakeState("8421.3")}), _entry(**{CONF_INTERVAL: 720}), _session(body=_answer(20 * 3600))))
    assert later.calls == []


def test_a_short_interval_needs_no_extra_push(later):
    asyncio.run(_push(FakeHass({METER: FakeState("8421.3")}), _entry(**{CONF_INTERVAL: 60}), _session(body=_answer(3600))))
    assert later.calls == []


@pytest.mark.parametrize("body", ["{}", "", "not json", "[1]", '{"nextAt": "soon"}', '{"nextAt": true}', '{"nextAt": -5}', '{"nextAt": 1e400}', '{"nextAt": 1000}'])
def test_no_usable_next_at_means_no_extra_push(later, body):
    pusher = asyncio.run(_push(FakeHass({METER: FakeState("8421.3")}), _entry(**{CONF_INTERVAL: 720}), _session(body=body)))
    assert pusher.last_error is None, "a push that arrived is a success, whatever the answer"
    assert later.calls == []


def test_a_later_push_replaces_the_waiting_one(later):
    hass = FakeHass({METER: FakeState("8421.3")})
    pusher = GreenUtilityLogPusher(hass, _entry(**{CONF_INTERVAL: 720}))
    with patch("custom_components.greenutilitylog.async_get_clientsession", return_value=_session(body=_answer(3 * 3600))):
        asyncio.run(pusher.async_push())
        asyncio.run(pusher.async_push())
    assert len(later.calls) == 2
    assert later.cancelled == 1, "only one extra push waits at a time"


def test_unloading_drops_the_waiting_push(later):
    hass = FakeHass({METER: FakeState("8421.3")})
    pusher = GreenUtilityLogPusher(hass, _entry(**{CONF_INTERVAL: 720}))
    with patch("custom_components.greenutilitylog.async_get_clientsession", return_value=_session(body=_answer(3600))):
        asyncio.run(pusher.async_push())
    pusher.async_stop()
    assert later.cancelled == 1
    assert pusher.next_push_at is None


def test_next_at_is_read_as_milliseconds():
    assert _next_at_of('{"nextAt": 1798070400000}').isoformat() == "2026-12-24T00:00:00+00:00"


def test_an_answer_that_cannot_be_read_leaves_the_push_a_success(later):
    session = _session()
    session.post.return_value.__aenter__.return_value.text = AsyncMock(side_effect=OSError("connection reset"))
    pusher = asyncio.run(_push(FakeHass({METER: FakeState("8421.3")}), _entry(**{CONF_INTERVAL: 720}), session))
    assert session.post.call_count == 1, "not sent again"
    assert pusher.last_error is None
    assert pusher.last_reading == 8421.3
    assert later.calls == []
