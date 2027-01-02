# Spec 15 — Report scales for every board, a scale per table, and unsure cells

**Status:** draft 2027-01-02, awaiting approval (the scale list and values below need Sahil's sign-off). Follows the extract prompt review (extract v4).

## Why

The app offers five boards (IB, CBSE, CAIE, CISCE, STATE), but only IB reports can be read today:

- **Only one scale exists in the database.** Extract returns a scale code (`scaleHint`); normalise looks it up in `scales` to find the board, and `scales` holds only `IB_OPCE`. Any other code, or none, fails the report with `UNKNOWN_SCALE`. The code already knows five scales (`src/lib/ontology/scales.ts`: `IB_OPCE`, `IB_MYP_1_8`, `EE_ME_AE_BE`, `CAIE_AG`, `PCT`), but four of them were never added to the database.
- **Common Indian scales aren't known at all:** CBSE's A1–E2 grades, and Beginning / Developing / Achieving / Excelling (seen on a real report in December).
- **One scale per report.** Extract reports only the first table's scale, but Indian report cards often grade subjects with letters or marks and co-scholastic areas with descriptors. Every table after the first is then read with the wrong scale.
- **One unsure cell fails the whole report.** Any cell under `EXTRACTION_CONFIDENCE_THRESHOLD` (0.85) returns `LOW_CONFIDENCE` and the parent gets "we couldn't read this report".

## 1. Scales

`src/lib/ontology/scales.ts` stays the source of truth for the values; a migration (`0030_report_scales.sql`) adds every scale to `scales` and `scale_values`, so the two match and `observations.scale_id` can reference them.

| Code | What it is | Values → 0..1 |
|---|---|---|
| `IB_OPCE` (exists) | Outstanding / Proficient / Consolidating / Emerging | O 1.0, P 0.75, C 0.5, E 0.25 |
| `IB_MYP_1_8` (code only) | MYP criterion levels 1–8 | n / 8 |
| `EE_ME_AE_BE` (code only) | Exceeding / Meeting / Approaching / Below expectations | 1.0, 0.75, 0.5, 0.25 |
| `CAIE_AG` (code only) | Cambridge A* to G | A* 1.0, A 0.9 … G 0.3 |
| `PCT` (code only) | A percentage or a mark out of 100 | n / 100 |
| **`CBSE_A1_E2`** (new) | CBSE 9-point grades | A1 1.0, A2 0.875, B1 0.75, B2 0.625, C1 0.5, C2 0.375, D 0.25, E1 0.125, E2 0.0 — **to confirm** |
| **`BDAE`** (new) | Beginning / Developing / Achieving / Excelling | B 0.25, D 0.5, A 0.75, E 1.0 — **to confirm** |

**Not included until we have a real report to copy from:** CBSE's Holistic Progress Card (`HPC_BAND`) descriptors, ICSE/CISCE letter grades and state-board grade schemes. Extract returns `null` for those tables (see §2), and the rest of the report still goes through.

**Board for skill matching** comes from the child's profile (`children.board`), not from the scale: a percentage means nothing about the board. If the child has no board, the scale's board is used, as today.

## 2. A scale per table (extract v5)

- Each cell gets `scaleHint`: the scale of the table it's in, using the codes above, or `null` if it matches none. The report-level `scaleHint` stays as the most common one, for anything that reads it.
- Normalise converts each cell with its own scale (`normaliseValue(cell.scaleHint, …)`); `observations.scale_id` already stores the scale per row.
- A cell whose scale is `null` is kept with `normalised: null, isAmbiguous: true` — its label and raw value stay on record for the report page and the report agent, but it doesn't feed findings as a score.
- A report fails `UNKNOWN_SCALE` only when **no** table has a known scale.

## 3. Unsure cells

- A cell under the confidence threshold no longer fails the report. It's saved with `normalised: null, isAmbiguous: true`, like an unknown scale, so it isn't scored.
- The report still fails `LOW_CONFIDENCE` if more than half of its cells are unsure: the photo or scan is probably too poor to use, and the parent is asked for a clearer one.

## 4. Evals and tests

- Unit tests: every new scale's values, per-cell scales in normalise, unsure cells kept but unscored, the 50% rule.
- Extract has no eval today; a small one needs sample report cards (one per board). **Sahil to provide samples he's happy to use**; real families' uploads aren't used without permission.

## Out of scope

- Point 2 of the extract review (skipping health, attendance and personal details) — later, as Sahil decided.
- HPC, ICSE and state-board scales until samples exist.
