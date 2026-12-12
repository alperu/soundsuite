# Task 60-09 — Roll out: observe, tune, enforce

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Status:** planned · **Size:** S ·
**Needs:** 60-02 to 60-08

## Steps

1. **Bake the model.** Put the NER model in the image or on the `/data` volume
   (`/data/v1/models/rehydra`), with `autoDownload: false` in production, so the server never
   fetches a model at request time.
2. **Deploy with `off`.** `./scripts/docker/update.sh --dry-run`, then `./scripts/docker/update.sh`.
   Confirm nothing changed for users.
3. **Observe for a week.** Set `observe` on `/admin/privacy`. Each day read the activity
   panel: counts by type, the types that look too high (false positives such as court
   names), and the ones at zero that should not be.
4. **Tune.** Add allow-list entries, adjust thresholds, fix recognizers. Each fix gets a
   synthetic test.
5. **Re-index.** D1–D4 are decided (2026-12-12). Turning
   `enforce` on changes the embedding stamp (`+mask1`), so the banner asks for a full
   re-index; plan it for a quiet time and watch OpenRouter spend.
6. **Enforce.** Switch to `enforce`. Watch `unrestored` and "blocked" counts for 3 days.
7. **Document.** Update `AGENTS.md` (architecture: privacy layer), `public/docs/install-mcp.md`
   (D4: results are masked, what the user types is not; how to use `/privacy/reveal`),
   and the parent doc status.

## Rollback

Set `privacy.mode = off` on `/admin/privacy`. No data migration is involved, so this is
instant. If the image itself is bad: `./scripts/docker/update.sh --rollback`.

## Done when

`enforce` has run 3 days on the server with no blocked request that the operator did not
expect and an `unrestored` rate under 1 %.
