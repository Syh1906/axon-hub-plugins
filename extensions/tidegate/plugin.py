"""Inject one build-time extension with go -overlay. Never edit the checkout."""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
PKG = "internal/server/orchestrator"
ANCHOR = "\tpipe := processor.PipelineFactory.Pipeline(\n\t\tinbound,\n\t\toutbound,\n\t\tpipelineOpts...,\n\t)"
SETUP = "\thealthGateTracker := withHealthGate("
SELECTOR = "selectCandidates(inbound, processor.quotaProvider)"
HOOK = """\tif tgGuard != nil {
\t\twrapped := processor.PipelineFactory.Pipeline(inbound, tgGuard, pipelineOpts...)
\t\treturn &tgPipe{wrapped, tgGuard}, outbound, healthGateTracker
\t}

"""
TESTS = "^Test(Tidegate|PersistentOutboundTransformer_CanRetry_429|HealthGateOutcome_Boundaries|RateLimitTracking_OnOutboundRawError_429WithoutRetryAfter|PassThroughAnthropicStream_HTTPRetryIsolation|ResponsesContinuationFiltersModelFormatsBeforeHealthGate)"


def run(args, cwd, env, capture=False):
    return subprocess.run(args, cwd=cwd, env=env, check=True, encoding="utf-8",
                          stdout=subprocess.PIPE if capture else None).stdout


def configure(src, tmp):
    package = src / PKG
    source = package / "orchestrator_pipeline.go"
    raw = source.read_text(encoding="utf-8")
    if any(raw.count(anchor) != 1 for anchor in (ANCHOR, SETUP, SELECTOR)) or "tgGuard" in raw or "tgOutbound" in raw:
        raise SystemExit("Axon pipeline entry changed: review the hook, no build produced.")
    raw = raw.replace(SELECTOR, "tgSelector")
    raw = raw.replace(SETUP, f"\ttgGuard, tgSelector := tgWrapSelector(outbound, {SELECTOR})\n" + SETUP)
    patched = tmp / source.name
    patched.write_text(raw.replace(ANCHOR, HOOK + ANCHOR), encoding="utf-8")
    replacements = {str(source): str(patched)}

    # 健康门控依赖 selectionTracker 的具体类型，只在计数入口暂存首选。
    balancer = package / "load_balancer.go"
    raw = balancer.read_text(encoding="utf-8")
    struct = "type LoadBalancer struct {\n"
    count = "\t\tlb.selectionTracker.IncrementChannelSelection(candidate.Channel.ID)"
    if raw.count(struct) != 1 or raw.count(count) != 1 or "tgOnSelect" in raw:
        raise SystemExit("Axon selection tracking changed: review the hook, no build produced.")
    raw = raw.replace(struct, struct + "\ttgOnSelect func(ChannelSelectionTracker, int)\n")
    patched = tmp / balancer.name
    patched.write_text(raw.replace(count, """\t\tif lb.tgOnSelect != nil {
\t\t\tlb.tgOnSelect(lb.selectionTracker, candidate.Channel.ID)
\t\t\treturn
\t\t}
""" + count), encoding="utf-8")
    replacements[str(balancer)] = str(patched)

    for name in ("config.go", "adapter.go", "guard.go", "guard_test.go"):
        path = package / ("tidegate_" + name)
        if path.exists() or not (HERE / name).is_file():
            raise SystemExit(f"Overlay collision or missing file: {name}")
        replacements[str(path)] = str(HERE / name)
    config = tmp / "overlay.json"
    config.write_text(json.dumps({"Replace": replacements}), encoding="utf-8")
    return "-overlay=" + str(config)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source", type=Path, help="Extracted upstream source root")
    cli.add_argument("--output", type=Path, help="Build Linux amd64 after tests (default: test only)")
    cli.add_argument("--revision", help="Full upstream commit, required for release")
    args = cli.parse_args()
    src = args.source.resolve()
    env = dict(os.environ, CGO_ENABLED="0", GOWORK="off")
    for key in ("GOOS", "GOARCH", "AXONHUB_TIDEGATE_CONFIG"):
        env.pop(key, None)
    with tempfile.TemporaryDirectory(prefix="tidegate-") as folder:
        temp = Path(folder)
        overlay = configure(src, temp)
        opts = ["-tags=nomsgpack,tidegate", "-mod=readonly", "-p=6", overlay]
        # Exercise the same configuration loader as the server, with only
        # the bundled example, never an operator's live routes or stateDir.
        test_env = dict(env, AXONHUB_TIDEGATE_CONFIG=str(HERE / "tidegate.example.json"))
        run(["go", "test", *opts, "-count=1", "-run", TESTS, "./" + PKG], src, test_env)
        if not args.output:
            return
        rev = args.revision or ""
        if not re.fullmatch("[a-f0-9]{40}", rev):
            raise SystemExit("Supply the upstream --revision (40 lowercase hex characters).")
        version = (src / "internal/build/VERSION").read_text(encoding="utf-8").strip()
        if not re.fullmatch("[A-Za-z0-9.+-]+", version):
            raise SystemExit("Invalid upstream version")
        dist = src / "internal/server/static/dist"
        index = (dist / "index.html").read_text(encoding="utf-8")
        assets = re.findall(r'(?:src|href)="(/assets/[^"]+\.(?:js|css))"', index)
        if not assets or not all((dist / item[1:]).is_file() for item in assets):
            raise SystemExit("Missing embedded frontend assets from the matching release")
        env.update(GOOS="linux", GOARCH="amd64")
        build = "github.com/looplj/axonhub/internal/build."
        stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        flags = f"-s -w -X {build}Version={version} -X {build}Commit={rev} -X {build}BuildTime={stamp}"
        output = args.output.resolve()
        run(["go", "build", *opts, "-buildvcs=false", "-trimpath", "-ldflags", flags, "-o", str(output), "./cmd/axonhub"], src, env)
        deps = run(["go", "version", "-m", str(output)], src, env, capture=True)
        replacement = run(["go", "list", "-m", "-f", "{{.Replace.Path}} {{.Replace.Version}}",
                           "github.com/tmaxmax/go-sse"], src, env, capture=True).strip()
        if not replacement.startswith("github.com/wtj-0527/go-sse ") or not re.search(
                r"dep\s+github.com/tmaxmax/go-sse\s+[^\n]+\n\s*=>\s+" +
                re.escape(replacement).replace(r"\ ", r"\s+") + r"\s", deps):
            raise SystemExit("Unexpected SSE dependency. Do not deploy this binary.")
        print(f"{version} {rev} tidegate: {output} ({output.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
