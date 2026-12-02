"""Offline synthetic regression corpus for stable, deterministic core checks."""
from itertools import product

from app.analyzers.context import SiteContext
from app.crawler.engine import build_page
from app.crawler.fetcher import FetchResult
from app.intelligence.pipeline import run_signal_detection, run_opportunity_engine


def _analyze(html: str):
    url = "https://fixture.invalid/"
    response = FetchResult(url=url, final_url=url, status_code=200, headers={"content-type": "text/html"},
                           content_type="text/html", text=html, size_bytes=len(html), elapsed_ms=50)
    page = build_page(response, 0, "fixture.invalid", is_home=True)
    ctx = SiteContext(input_url=url, final_url=url, pages=[page], https_in_use=True)
    signals = run_signal_detection(ctx)
    return {signal.signal_type for signal in signals}, ctx, signals


def test_service_profiles_can_customize_or_disable_rules_without_changing_evidence():
    html = "<html lang='en'><head><title>A complete business title</title><meta name='description' content='A sufficiently clear description for this page'><meta name='viewport' content='width=device-width'><link rel='canonical' href='https://fixture.invalid/'></head><body><h1>Business</h1></body></html>"
    _, ctx, signals = _analyze(html)
    defaults = run_opportunity_engine(ctx, signals)
    if defaults:
        item = defaults[0].to_dict()
        assert item["business_activity"]["status"] == "not_assessed"
        assert item["observable_buying_signals"]["status"] == "not_assessed"
        assert item["purchase_intent"].startswith("Unverified")
    # This healthy fixture can still produce heuristic recommendations. Custom
    # profiles change only a displayed service name/relevance or enable flag.
    profile = {"seo_foundations": {"service": "SEO review", "relevance": 0.5, "coverage_target": 3},
               "analytics_tracking": {"enabled": False}, "unknown_rule": {"enabled": False}}
    changed = run_opportunity_engine(ctx, signals, profile)
    assert all(row.rule_id != "analytics_tracking" for row in changed)
    if any(row.rule_id == "seo_foundations" for row in defaults):
        before = next(row for row in defaults if row.rule_id == "seo_foundations")
        after = next(row for row in changed if row.rule_id == "seo_foundations")
        assert after.service == "SEO review" and after.score != before.score
        assert after.signal_types == before.signal_types
    # Invalid overrides are ignored and bounded; they cannot inject new signals.
    bounded = run_opportunity_engine(ctx, signals, {"seo_foundations": {"relevance": 999, "coverage_target": -8, "service": "x" * 121}})
    if any(row.rule_id == "seo_foundations" for row in defaults):
        before = next(row for row in defaults if row.rule_id == "seo_foundations")
        after = next(row for row in bounded if row.rule_id == "seo_foundations")
        assert after.service == before.service and after.score == before.score


def test_synthetic_offline_regression_corpus_tracks_true_false_positive_and_negative_counts():
    # 32 isolated combinations across five independently observable HTML checks.
    # These are purpose-built fixtures, not copied third-party site data.
    rules = ("missing_title", "missing_meta_description", "missing_viewport", "missing_h1", "missing_canonical")
    tp = fp = fn = tn = 0
    cases = list(product((False, True), repeat=len(rules)))
    for case in cases:
        title, description, viewport, h1, canonical = case
        head = "<head>"
        if not title:
            head += "<title>Useful and descriptive business page</title>"
        if not description:
            head += "<meta name='description' content='Useful service information for visitors'>"
        if not viewport:
            head += "<meta name='viewport' content='width=device-width, initial-scale=1'>"
        if not canonical:
            head += "<link rel='canonical' href='https://fixture.invalid/'>"
        body = "<body>" + ("" if h1 else "<h1>Business services</h1>") + "</body>"
        detected, _, _ = _analyze("<html lang='en'>" + head + "</head>" + body + "</html>")
        for signal, expected in zip(rules, case):
            actual = signal in detected
            if expected and actual:
                tp += 1
            elif actual:
                fp += 1
            elif expected:
                fn += 1
            else:
                tn += 1
    assert len(cases) == 32
    assert {"tp": tp, "fp": fp, "fn": fn, "tn": tn} == {"tp": 80, "fp": 0, "fn": 0, "tn": 80}
