# WebSignal offline regression report

## Run

The synthetic offline baseline was run with:

```powershell
python -m pytest python/websignal/tests/test_profiles_and_regression_corpus.py -q
```

Observed result: **2 passed**. The deterministic metadata matrix evaluates 32 generated HTML fixtures across five checks (missing title, meta description, viewport, H1, and canonical link), for 160 expected/observed signal decisions.

| Measure | Count |
| --- | ---: |
| True positives | 80 |
| False positives | 0 |
| False negatives | 0 |
| True negatives | 80 |

These counts describe only this synthetic matrix. They are not evidence of real-world precision or recall and do not measure severity classification, evidence quality, confidence calibration, technology detection, JavaScript rendering, consent management, CMS behavior, redirects, or unavailable third-party data. The matrix is a regression check for the five deterministic HTML checks, not a general scanner accuracy claim.

The Python test suite also contains local-server, mocked-DNS, redirect, robots, analyzer, AI, PageSpeed, CrUX, queue-recovery, report, and API workflow tests. Those tests are separately counted in the run output; this page does not combine different test types into an accuracy percentage.

## Remaining corpus work

The requested representative 30–50 sanitized site fixtures across WordPress, Elementor, Shopify, Wix, Blogger, JavaScript-heavy apps, tag managers, consent-managed analytics, lazy images, broken links, and redirects are not complete. Add independent labeled fixtures and evaluate each relevant rule before making claims about accuracy across those platforms.
