"""Curation worker run loop.

    python -m engine.service.worker

One process handles one run at a time. The engine holds mutable module-level state
(an open ClinVar tabix handle, an in-process HTTP cache) and is not thread-safe, so
concurrency comes from running more replicas — never more threads.

Liveness and readiness are served from a small stdlib HTTP server rather than a web
framework: the worker is a polling client, and two probe endpoints do not justify
pulling in an ASGI stack. Readiness stays false until the engine has finished
mounting its reference data, which takes minutes.
"""
from __future__ import annotations

import json
import os
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional

from .adapter import to_curation_document
from .api_client import ClaimedRun, EngineApiClient, EngineApiError
from .config import WorkerSettings
from .hgmd_reference import resolve_hgmd_path, hgmd_identity
from .engine_bridge import EngineAnalysisError, is_ready, load_engine, load_error

_shutdown = threading.Event()
_current_run_id: Optional[int] = None


class _ProbeHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        if self.path == "/healthz":
            self._respond(200, {"status": "alive"})
        elif self.path == "/readyz":
            if is_ready():
                self._respond(200, {"status": "ready"})
            else:
                self._respond(503, {"status": "loading", "error": load_error()})
        else:
            self._respond(404, {"error": "not_found"})

    def _respond(self, status: int, body: dict[str, Any]) -> None:
        payload = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_args: Any) -> None:
        # Probe traffic is every few seconds; logging it drowns out the run log.
        return


def _start_probe_server(port: int) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer(("0.0.0.0", port), _ProbeHandler)
    thread = threading.Thread(target=server.serve_forever, name="probes", daemon=True)
    thread.start()
    print(f"[worker] probes listening on :{port}", flush=True)
    return server


class _Heartbeat:
    """Keeps the lease alive for as long as a run is in flight."""

    def __init__(self, client: EngineApiClient, run_id: int, interval: float) -> None:
        self._client = client
        self._run_id = run_id
        self._interval = interval
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name=f"heartbeat-{run_id}", daemon=True)

    def __enter__(self) -> "_Heartbeat":
        self._thread.start()
        return self

    def __exit__(self, *_exc: Any) -> None:
        self._stop.set()
        self._thread.join(timeout=5)

    def _loop(self) -> None:
        while not self._stop.wait(self._interval):
            try:
                self._client.heartbeat(self._run_id)
            except EngineApiError as exc:
                # A rejected heartbeat means the reaper already requeued this run.
                # Keep going; `complete` will be rejected too and the loop moves on.
                print(f"[worker] heartbeat rejected for run {self._run_id}: {exc}", flush=True)


def _process(client: EngineApiClient, settings: WorkerSettings, run: ClaimedRun) -> None:
    global _current_run_id
    _current_run_id = run.run_id
    print(
        f"[worker] run {run.run_id}: {run.gene} {run.hgvs_c} (attempt {run.attempt})",
        flush=True,
    )

    if run.reference_build not in ("GRCh38", "GRCh37"):
        client.fail(
            run.run_id,
            message=f"Curation supports GRCh38 and GRCh37 (lifted). This run is {run.reference_build}.",
            kind="unsupported_reference_build",
            retryable=False,
        )
        return

    with _Heartbeat(client, run.run_id, settings.heartbeat_interval_seconds):
        try:
            client.report_event(
                run.run_id, status="running", message=f"Engine analysis started. GXDB reference: {os.path.basename(settings.hgmd_path) if settings.hgmd_enabled else 'disabled'}.", progress=5
            )
            raw, duration_ms = analyze_run(run, settings)

            client.report_event(
                run.run_id, status="running", message="Mapping engine output.", progress=70
            )
            document = to_curation_document(
                raw,
                engine_version=settings.engine_version,
                duration_ms=duration_ms,
                hgmd_enabled=settings.hgmd_enabled,
                gemini_enabled=settings.gemini_enabled,
                requested_gene=run.gene,
                requested_hgvs_c=run.hgvs_c,
            )
            document_payload = json.loads(document.model_dump_json(by_alias=True))

            client.report_event(
                run.run_id, status="running", message="Archiving results.", progress=85
            )
            document_hash = client.upload(run.document_upload, document_payload)
            raw_hash = client.upload(run.raw_upload, raw)

            client.complete(
                run.run_id,
                document=document_payload,
                document_key=run.document_upload.key,
                document_hash=document_hash,
                raw_key=run.raw_upload.key,
                raw_hash=raw_hash,
                timings={"engineMs": duration_ms},
            )
            print(f"[worker] run {run.run_id} succeeded in {duration_ms}ms", flush=True)

        except EngineAnalysisError as exc:
            # The engine rejected the variant. Retrying the same input will not help.
            client.fail(run.run_id, message=str(exc), kind="engine_analysis", retryable=False)
            print(f"[worker] run {run.run_id} failed: {exc}", flush=True)
        except ValueError as exc:
            # Adapter or contract violation: a code bug, not a transient fault.
            client.fail(run.run_id, message=str(exc), kind="contract", retryable=False)
            print(f"[worker] run {run.run_id} contract error: {exc}", flush=True)
        except Exception as exc:  # noqa: BLE001 - network, storage, timeouts
            client.fail(
                run.run_id,
                message=f"{type(exc).__name__}: {exc}",
                kind="transient",
                retryable=True,
            )
            print(f"[worker] run {run.run_id} transient error: {exc}", flush=True)


def analyze_run(run: ClaimedRun, settings: WorkerSettings) -> tuple[dict[str, Any], int]:
    from .engine_bridge import analyze

    genomic = None
    if run.genomic_chrom and run.genomic_pos and run.genomic_ref and run.genomic_alt:
        genomic = {
            "chrom": run.genomic_chrom,
            "pos": run.genomic_pos,
            "ref": run.genomic_ref,
            "alt": run.genomic_alt,
        }
    return analyze(
        gene=run.gene,
        hgvs_c=run.hgvs_c,
        transcript=run.transcript,
        hgvs_p=run.hgvs_p,
        clinical_notes=run.clinical_notes,
        engine_version=settings.engine_version,
        run_literature=settings.run_literature and run.run_literature,
        genomic=genomic,
    )


def _claim_when_ready(client: EngineApiClient, settings: WorkerSettings) -> Optional[ClaimedRun]:
    """Claim the next run, retrying while the API process restarts."""
    deadline = time.time() + 30
    while not _shutdown.is_set():
        try:
            return client.claim()
        except EngineApiError as exc:
            print(f"[worker] claim failed: {exc}", flush=True)
            if time.time() >= deadline:
                return None
            _shutdown.wait(min(2, settings.poll_interval_seconds))
    return None


def _install_signal_handlers() -> None:
    def handle(signum: int, _frame: Any) -> None:
        print(f"[worker] signal {signum}; finishing current run then exiting", flush=True)
        _shutdown.set()

    signal.signal(signal.SIGTERM, handle)
    signal.signal(signal.SIGINT, handle)


def main(argv: Optional[list[str]] = None) -> int:
    del argv
    settings = WorkerSettings.from_env()
    settings.apply_engine_env()
    mounted_hgmd = hgmd_identity(settings.hgmd_path or os.environ.get("VC_HGMD_PATH", "")) if settings.hgmd_enabled else None

    print(f"[worker] GXDB reference: {settings.hgmd_path if settings.hgmd_enabled else 'disabled'}", flush=True)

    _install_signal_handlers()
    probe_server = _start_probe_server(settings.health_port)

    print(
        f"[worker] id={settings.worker_id} engine={settings.engine_version} "
        f"hgmd={'on' if settings.hgmd_enabled else 'off'} "
        f"gemini={'on' if settings.gemini_enabled else 'off'}",
        flush=True,
    )

    client = EngineApiClient(settings.api_url, settings.worker_token, settings.worker_id)

    # Claim before the reference mount so the row leaves Queued immediately.
    # Heartbeats keep the lease alive while ClinVar and HGMD load.
    startup_run = _claim_when_ready(client, settings)
    startup_heartbeat: Optional[_Heartbeat] = None
    if startup_run is not None:
        print(
            f"[worker] run {startup_run.run_id} loading: {startup_run.gene} {startup_run.hgvs_c}",
            flush=True,
        )
        try:
            client.heartbeat(startup_run.run_id)
        except EngineApiError as exc:
            print(f"[worker] heartbeat failed for run {startup_run.run_id}: {exc}", flush=True)
        startup_heartbeat = _Heartbeat(client, startup_run.run_id, settings.heartbeat_interval_seconds)
        startup_heartbeat.__enter__()

    try:
        load_engine(settings.engine_version)
    except Exception as exc:  # noqa: BLE001
        print(f"[worker] fatal: engine failed to load: {exc}", flush=True)
        if startup_heartbeat is not None:
            startup_heartbeat.__exit__(None, None, None)
        if startup_run is not None:
            try:
                client.fail(
                    startup_run.run_id,
                    message=f"Engine failed to load: {exc}",
                    kind="engine_load",
                    retryable=False,
                )
            except EngineApiError as fail_exc:
                print(f"[worker] could not fail run {startup_run.run_id}: {fail_exc}", flush=True)
        probe_server.shutdown()
        return 1

    if startup_heartbeat is not None:
        startup_heartbeat.__exit__(None, None, None)

    llm_via_proxy = False
    if settings.gemini_enabled:
        try:
            llm_via_proxy = bool(client.health().get("llm"))
        except EngineApiError as exc:
            print(f"[worker] engine API health check failed: {exc}", flush=True)
        if llm_via_proxy:
            from .engine_bridge import install_llm_proxy

            os.environ["GVI_LLM_PROXY_URL"] = f"{settings.api_url}/api/engine/v1/llm"
            install_llm_proxy(
                lambda prompt, model=None: client.complete_llm(prompt, run_id=_current_run_id)
            )
            print("[worker] LLM via GVI proxy", flush=True)
        elif not os.environ.get("GEMINI_API_KEY", "").strip():
            os.environ["VC_DISABLE_GEMINI"] = "1"
            print("[worker] LLM disabled (proxy not configured, no Gemini key)", flush=True)

    if startup_run is not None:
        _process(client, settings, startup_run)

    idle_logged = False
    while not _shutdown.is_set():
        if settings.hgmd_enabled:
            try:
                desired = hgmd_identity(resolve_hgmd_path(settings.data_root))
            except (OSError, ValueError) as exc:
                print(f"[worker] GXDB reference unavailable: {exc}; not claiming another variant", flush=True)
                _shutdown.wait(settings.poll_interval_seconds)
                continue
            if desired != mounted_hgmd:
                print("[worker] GXDB version changed; current variant complete, restarting reference load", flush=True)
                probe_server.shutdown()
                probe_server.server_close()
                os.execv(sys.executable, [sys.executable, "-m", "engine.service.worker"])
        try:
            run = client.claim()
        except EngineApiError as exc:
            print(f"[worker] claim failed: {exc}", flush=True)
            _shutdown.wait(settings.poll_interval_seconds)
            continue

        if run is None:
            if not idle_logged:
                print("[worker] queue empty; polling", flush=True)
                idle_logged = True
            _shutdown.wait(settings.poll_interval_seconds)
            continue

        idle_logged = False
        _process(client, settings, run)

    probe_server.shutdown()
    print("[worker] stopped", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
