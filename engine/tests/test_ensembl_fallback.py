"""Ensembl REST falls over to the reachable frontend when the public address is dead."""

import subprocess
from pathlib import Path


def _session_class():
    source = Path(__file__).resolve().parents[1].joinpath("app_v11.py").read_text()
    cut = source.split("http_session = EnsemblCurlSession()", 1)[0]
    cut += "http_session = EnsemblCurlSession()\n"
    namespace = {"subprocess": subprocess}
    exec(compile(cut, "app_v11.py", "exec"), namespace)
    return namespace["EnsemblCurlSession"], namespace


def test_connect_timeout_pins_the_reachable_frontend(monkeypatch):
    import requests

    cls, namespace = _session_class()
    session = cls()
    calls = {"n": 0}

    def refuse(*_args, **_kwargs):
        calls["n"] += 1
        raise requests.exceptions.ConnectTimeout("Connection to rest.ensembl.org timed out")

    session._session.get = refuse
    monkeypatch.setattr(session, "_ensembl_fallback_ip", lambda: "193.62.193.83")

    def fake_run(cmd, **_kwargs):
        namespace["captured"] = cmd

        class Result:
            returncode = 0
            stdout = '{"ping":1}200'

        return Result()

    monkeypatch.setattr(namespace["subprocess"], "run", fake_run)
    response = session.get("https://rest.ensembl.org/info/ping", timeout=120)
    assert calls["n"] == 1
    assert response.status_code == 200
    assert "--resolve" in namespace["captured"]
    assert "rest.ensembl.org:443:193.62.193.83" in namespace["captured"]


def test_successful_ensembl_request_does_not_pin(monkeypatch):
    cls, namespace = _session_class()
    session = cls()

    class Ok:
        status_code = 200
        text = '{"ping":1}'
        headers = {}

        def json(self):
            return {"ping": 1}

    session._session.get = lambda *_args, **_kwargs: Ok()

    def fail_run(*_args, **_kwargs):
        raise AssertionError("curl should not run")

    monkeypatch.setattr(namespace["subprocess"], "run", fail_run)
    response = session.get("https://rest.ensembl.org/info/ping", timeout=30)
    assert response.status_code == 200
