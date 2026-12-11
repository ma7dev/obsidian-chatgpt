# Verification — 2026-12-08

This records checks performed for the public self-hosting app. It is evidence for a particular revision and deployment, not a guarantee for every installation.

| Check                                | Result                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------ |
| Local `npm test`                     | 44 passed, zero failed; includes gateway isolation and guarded mutations |
| Connected ChatGPT app                | Live health and existing test vault note read succeeded                  |
| Public HTTPS backend without a token | Rejected with HTTP 401                                                   |
| Public GitHub repository             | Confirmed public                                                         |
| Hosted app audience                  | Public link access enabled                                               |
| Another person's account onboarding  | Not independently tested                                                 |
| Every web/mobile client              | Not independently tested                                                 |

Create/update tests use disposable fixtures. Existing personal study material and vault notes were not changed by this verification. Device synchronization is separate from a successful API response. A public app link does not imply approval or listing in an app directory.
