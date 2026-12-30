# Browser bridge validation

Local Blood 0.0.26 check, build, test and lint succeeded; API and project harnesses still pass. The new local contract-only browser harness validates the full graph before child launch, rejects conflicting exit/evidence and malformed bridge JSON, and launches the actual Node adapter with a deliberately absent Chromium directory; the resulting failure is persisted, not reported as a pass. v0.0.3 history remains readable.

Local Chromium download from the official Playwright CDN was blocked (HTTP 403) and was not worked around. The branch-only CI installs pinned Playwright and Chromium independently and runs the seven-step real browser fixture, intentional assertion failure/screenshot/skip case, and cross-origin redirect refusal. Until that CI succeeds on this commit, the UI interactions are not verified. No external or production sites tested.
