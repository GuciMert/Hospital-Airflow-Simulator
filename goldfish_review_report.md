# Goldfish Annotated Review Report

Status: resolved

**Target:** `review/page.md` (full file; the text of the published page, exported from the rendered page) with `model.js`, `src/ui.js`, `src/body.html`, `tests/` as context.

Round 1, five reviewers dispatched directly, none failed: codebase-details (17 findings), comprehension (14), design (14), style (25), zoom-out (11). 81 findings: 3 Blocker, 40 Major, 38 Nit.

Gate: the owner asked for every problem to be fixed and to be told when the page is ready, so the gate was taken as "auto accept". PROPOSE FIX items are applied. ESCALATE items were not changed and are listed first.

Line numbers refer to the files as reviewed; the files have changed since.

## Escalated to the owner (not changed)

| Finding | What the reviewer asks | Why it is the owner's call |
|---|---|---|
| zoom-out-1-2 (Major) | Cut the ambient air-quality half: formaldehyde, normalised concentration, cleanroom class, and move PM, counts and CO₂ off the first screen. | The owner's brief names four groups of results: infectious aerosol and risk, size-resolved particles, CO₂ and gases, temperature and humidity. That decision was made in conversation and is in no file the reviewer could read. The part of the finding that is a naming fault (one switch and one tab both called "particles") is fixed under style-1-9. |
| zoom-out-1-3 (Major) | Delete the room heat balance and the temperature panel. | Temperature and humidity are one of the four groups of the brief. The reviewer is right that the room temperature leaves its set point only when the reheat runs out of range; the page now says so under Assumptions and limits. |
| zoom-out-1-4 (Major) | Remove the coherent-stream correction. | It was added at the owner's request to correct the door results, and it is what brings the velocity that stops back-flow from 0.27 to 0.31 m/s against 0.34 observed. The cheaper half of the finding is applied: the 14 Lidwell test rows are now two, and the digitised curve is labelled as no independent check. |
| zoom-out-1-6 (Major if an anteroom follows) | Refactor `flows()` into a list of flows between named zones before a third zone is added. | Whether the anteroom is built is the owner's decision. The page states that there is none. |
| design-1-6 (Major), part | Read the source of the default mixing factor, or stop citing it as a measurement. | The Oklahoma document could not be opened from this environment. The text is calibrated everywhere ("reported", "read in excerpts"), but the full text has to be read by someone who can open it. |
| design-1-9 (Major), part | Publish the Python cross-check and its table. | The script needs the project's source beside it to run. Where the source is published is the owner's decision. The page now says that the script is not part of the page and what it cannot check. |
| style-1-4 (Major), part | Delete the footer line "Simplified model for educational and portfolio purposes". | The sentence is required by the owner's brief. It is kept; the strip on the first screen now adds "No basis for design or clinical decisions". |
| style-1-17 (Nit), part | Rename "Reset" to "Restart simulation". | The brief names the three buttons. Kept. |

## The owner's answers of 3 December 2026 and what version 6 does with them

| Finding | Answer | In version 6 |
|---|---|---|
| zoom-out-1-2 | Keep the air-quality part, but short. | The table has four rows: PM2.5, particles ≥ 0.5 µm, CO₂ and relative humidity. Formaldehyde, the normalised concentration, the cleanroom class and the respirable mass are gone; the infection figures moved to the readings of the panel. |
| zoom-out-1-3 | Remove the heat balance if it is not needed; if its result is constant, state the result. | No heat balance is solved: the room temperature is the set point. The page says that in the 24 states examined with the earlier balance the reheater held the set point. Humidity is still computed. |
| zoom-out-1-4 | Whichever is correct academically. | The correction stays: it is part of Lidwell's own model and brings the calculation closer to his observations. The page names the two choices in it that are not Lidwell's. |
| zoom-out-1-6 | Add the anteroom. | A third zone with two doors. `flows()` hands the layout with anteroom to a routine of its own (`flowsAnte`) and both share the closing step; the general refactor into a list of flows was not done. Model tests, the Python cross-check and the page cover the anteroom. |
| design-1-6, part | The document could not be found. | On 3 December 2026 its address no longer led to it. The default of 1.2 now rests on the range measured by Fisk et al. (1997), 1.12–1.45; the Oklahoma value is cited as known from excerpts only. |
| design-1-9, part | The project goes to GitHub. | `tests/crosscheck.py` is in the repository and the page says so. |
| style-1-4, part | The page is a mathematical simulation of an ideal setting. | The strip on the first screen says so; the footer line stays. |
| style-1-17, part | "Reset simulation". | Renamed. |

## Blockers

### [design-1-1] [`egm-design`] - Severity: Blocker
*   **Affected Scope:** page.md 312, 338, 252-307; `ui.js` renderValidation; `model.js` validation(). Same defect: style-1-1 (Blocker), comprehension-1-1 (Major), codebase-details-1-3 (Major).
*   **Discrepancy Description:** The summary "20 rows … 16 within 15% … the 3 that depart further all concern the house" counted three rows that are not measurements, twelve rows from the hospital whose data supplied the door coefficients, and left out four rows in which the model is 18 to 61% low because they were stored as text.
*   **Rationale:** It is the page's only quantitative statement of accuracy, and the independent evidence was much thinner than it said.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Verified by counting the rows in `validation()`.
*   ***Proposed Edit:***
    *   `model.js` validation(): every row carries a standing (`cal`, `fit`, `ref`, `nt`, or independent). The four reduction rows carry their relative difference. The Glasgow rows all use Lidwell's 0.14 m/s (the fitted 0.133 is gone). The house rows no longer multiply the indoor-outdoor difference by the hospital ratio 1.5.
    *   `ui.js`: a column "Standing of the row"; only independent rows are tallied. New summary: 9 independent single values, 1 within 15%, 4 within 25%, 5 further off (3 house door, 2 door cycle); 9 independent ranges, model inside 6; 13 values from the calibration data counted apart; "No row tests the room concentration or the clearance time".
    *   `body.html`: "Where the model agrees" and "Where it departs" rewritten to match the rows.

### [design-1-2] [`egm-design`] - Severity: Blocker
*   **Affected Scope:** page.md 51; `model.js` outputs() 522-524.
*   **Discrepancy Description:** The "99% clearance time" was ln(100) over the room's own loss rate, with corridor air counted as clean. With the door open it showed 11 min while the simulation needs about an hour.
*   **Rationale:** Wrong by a factor of five in the unsafe direction, in a state the page invites the reader to try.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Reproduced before the fix: readout 10.9 min, time stepping 60.4 min (`tests/regress_model.js`).
*   ***Proposed Edit:***
    *   `model.js`: `clear99()` solves the two-zone system from the steady state the source set up; `outputs().t99` uses it. Now 57.7 min with the door open, 23.1 min closed.
    *   Tests: `clear2` on the page (two-zone solution against time stepping, 0.01% apart) and three cases in `tests/regress_model.js`. `crosscheck.py` computes the same time by matrix exponential; agreement 4e-6.
    *   Page: the readout is labelled "99% clearance time once the source stops" and the definition is in the model description.

### [style-1-1] [`egm-style`] - Severity: Blocker
*   See design-1-1. Line 330 now also quotes the two rows with a 3 °C temperature difference.

## Major

### [design-1-3] [`egm-design`]
*   **Affected Scope:** `model.js` flows() 383-388; page.md 561-565.
*   **Discrepancy Description:** The bypass share of the mixing factor was capped by the exhaust flow, so with the fan stopped the room became perfectly mixed. Above a factor of 1.58 a fan failure improved the room.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Reproduced: with a factor of 3 the room fell from 0.052 to 0.030 quanta/m³ when the fan stopped.
*   ***Proposed Edit:*** The factor now acts whatever the outlet. The air that leaves the room is a mixture of room air and bypassing air (`deriv`, moisture included), so aerosol is conserved; `steadyQuanta` and `crosscheck.py` follow. Tests `mixstop`, `mixcons`, and a check that stopping the fan raises the room concentration for factors 1.2, 2 and 3. The sentence "no path to short-circuit to" is gone. Fan stopped, default room: 0.036 quanta/m³ (was 0.030), corridor 47% of the room (was 56%).

### [design-1-4] [`egm-design`]
*   **Discrepancy Description:** With the door closed and the room negative the model can return no escape, whatever the pressure. The criterion changes a tick and no output; row 302 compared a constant with a measurement.
*   ***AI Suggestion:*** PROPOSE FIX (text). An exchange term for pressure fluctuation would be a new model and is not added.
*   ***Proposed Edit:*** Stated in the compliance note and under Assumptions and limits; the row is marked "Not a test"; the paragraph on the hospital ward is reworded.

### [design-1-5] [`egm-design`]
*   **Discrepancy Description:** The intervals leave out assumed inputs (corridor volume and air changes, leak split, temperature difference); the prior behind "55%" is unstated; ranges do not narrow after calibration; the column "With default values" holds the present values.
*   ***AI Suggestion:*** PROPOSE FIX for the statements; DECLINE sampling four more inputs.
*   ***Justification:*** Those four are properties of the building that the reader sets, not coefficients with a literature range. Saying what the rows are conditional on is the smaller honest change.
*   ***Proposed Edit:*** Header "With the present values". The note now gives the leakage area up to which the room meets the criterion (492 cm² by default), says that the ranges stay fixed after calibration, and gives the open-door flow with no temperature difference (207 against 725 m³/h). A static note names the corridor assumptions.

### [design-1-6] [`egm-design`]
*   ***AI Suggestion:*** PROPOSE FIX, and ESCALATE for reading the source (above).
*   ***Proposed Edit:*** The factor now applies to the portable HEPA unit (`F.mH`, test `hepamix`; with the unit on the clearance time is 13.0 min, was 11.9). Text: "reported … read in excerpts only", "how deposition was treated in deriving it is not known", and the remark that the default January case has supply air warmer than the room. The NIOSH case stays beside the default under Model test.

### [design-1-7] [`egm-design`]
*   **Discrepancy Description:** The house door was called a limit of validity on an untested explanation; the row applied the hospital ratio 1.5 to an indoor-outdoor difference.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Rows rerun without the ratio (37 to 59% high instead of 71 to 96%). The text reports an open disagreement in the exchange coefficient (0.65 against 0.41 to 0.49). The sampled range of the coefficient is widened to 0.40-0.75. The open-door results are described as upper bounds.

### [design-1-8] [`egm-design`]
*   **Discrepancy Description:** Return air has the composition of the corridor zone; the page did not say that room CO₂ and humidity follow from it.
*   ***AI Suggestion:*** PROPOSE FIX (text)
*   ***Justification:*** Confirmed by running the model with nobody in the corridor: 28.7% and 508 ppm against 32.9% and 765 ppm.
*   ***Proposed Edit:*** Stated under Assumptions and limits with those numbers, together with the composition of the make-up air (codebase-details-1-10).

### [design-1-9] [`egm-design`]
*   ***AI Suggestion:*** PROPOSE FIX; one part CONTEST; one part ESCALATE (above).
*   ***Justification of the contest:*** The Table B.1 rows are not the guideline's formula against itself: `decayTest()` in `model.js` steps the full model in time and the result is compared with the table. The two-way branch of the closed-door gap is the same routine (`tallOpening`) that the open-door test exercises; the note of that test now says so.
*   ***Proposed Edit:*** Rows that compared an expression with itself are removed (`cohlim`, `depinterp`, `swingvol`, `closevol`); the eight coherent-stream rows are one row labelled as a guard of the digitisation. New rows: `timestepfree` (temperature and humidity free), `clear2`, `mixcons`, `hepamix`. A column "Allowed" shows every tolerance. 44 rows. The cross-check paragraph says what it cannot check.

### [comprehension-1-2], [style-1-8], [zoom-out-1-1]
*   ***AI Suggestion:*** PROPOSE FIX; DECLINE moving City and Period below the simulator and adding a strip of scenario results (the city presets are a headline feature of the brief, and the simulator answers the scenarios by use).
*   ***Proposed Edit:*** The subtitle is the question the page answers and expands "AII". A hint says the run starts at steady state and what to try. ACH and quantum are defined under the readouts. The readouts name the source (pathogen and rate). The pressure verdict carries the interval for a room of unmeasured leakage with a link to the uncertainty section.

### [comprehension-1-3]
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** The panel lists every flow in and out at one density, rounded so that the two sides add up (supply 380, door gap 127, wall leaks 69, facade leaks 24 = exhaust 600). "Supply: clean air" is "filtered air".

### [comprehension-1-4], [style-1-16]
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** The compliance note states the rule for "Met" and "Caution" and which rows restate inputs (design-1-10). City rows read "All met", "Caution: …" or "Not met: …".

### [comprehension-1-5], [style-1-3], [style-1-2]
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** "Published value" heads the column. Sources read only in excerpts, abstracts or a press release say so where they are cited. Sentences that told what the author did are replaced by statements of what the evidence is.

### [comprehension-1-6]
*   ***AI Suggestion:*** PROPOSE FIX (text). The range stays 1.0-1.5.
*   ***Justification:*** Sampling up to 3 would give a rule of thumb the weight of the measurements. The page now says which figure serves which purpose.

### [comprehension-1-7], [codebase-details-1-1], [design-1-11]
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** The description names both probabilities and gives both formulas with the protection factor. The probability since the start, computed but never shown, is now a row of the air-quality table.

### [comprehension-1-8]
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Each group states its coefficients; the Glasgow rows are marked "Same data as the door coefficients"; one turbulence velocity for that hospital.

### [comprehension-1-9]
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** The reviewer is right: with Δp as room minus corridor the printed equation had the wrong sign.
*   ***Proposed Edit:*** Equation corrected and its symbols defined; the paragraph on β says which stream is multiplied, what the curve depends on, and which two choices are not Lidwell's (codebase-details-1-11, design-1-13).

### [codebase-details-1-2]
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** The 5.5 µm row uses the rate of the 5-10 µm class (2.7 h⁻¹, 44% above the range). The text states the three rules of the particle model that were missing (codebase-details-1-9).

### [style-1-4]
*   ***AI Suggestion:*** PROPOSE FIX in part, ESCALATE in part (above).
*   ***Proposed Edit:*** Strip: "… No basis for design or clinical decisions." Under the readouts and in the table: the probabilities compare scenarios.

### [style-1-5]
*   ***AI Suggestion:*** PROPOSE FIX. Header "ASHRAE 170-2021"; the note says what is confirmed for 2025 and what only for 2021.

### [style-1-6], [design-1-14], [comprehension-1-12], [codebase-details-1-14]
*   ***AI Suggestion:*** PROPOSE FIX. Each sentence now says what its row says; one value for the Fisk range (1.12-1.45), the passage volume (0.25-0.54 m³, also as sampled range) and the leaf share (38-67%).

### [style-1-7], [comprehension-1-10], [codebase-details-1-12]
*   ***AI Suggestion:*** PROPOSE FIX. Tolerance column; inputs that differ from the defaults are named in the notes; one pass rule for the decay test and for Table B.1, both in `model.js` (zoom-out-1-5).

### [style-1-9]
*   ***AI Suggestion:*** PROPOSE FIX. The switch is "Aerosol source"; "particles" is kept for PM and counts. The owner is told, because the brief calls the switch "particle source".

### [style-1-10], [style-1-11], [style-1-12], [style-1-13], [style-1-14], [style-1-15]
*   ***AI Suggestion:*** PROPOSE FIX. One unit per row; signed pressure differences throughout; flow offsets in m³/h with the source unit beside them, the calibration input included; a symbol list and one symbol per quantity; two fixed terms for the two temperature differences; the four judgements replaced by the direction of the error.

### [zoom-out-1-5]
*   ***AI Suggestion:*** PROPOSE FIX, except the second door mass balance (`doorSolve`), which shares `openDoor()` and is left.
*   ***Proposed Edit:*** `b1Table()` and the decay verdict in the model; the panel takes its status from the compliance row; `DP_MIN` once; `warnIds` in `cityTable`; `sweptVol()`.

## Nits

| Finding | Suggestion | What was done or why not |
|---|---|---|
| codebase-details-1-4 | PROPOSE FIX | "three sets … a fourth with it switched off". |
| codebase-details-1-5 | PROPOSE FIX | Quadrature is claimed for the steady states only. |
| codebase-details-1-6 | PROPOSE FIX | Mixing factor applied to the HEPA unit (design-1-6). |
| codebase-details-1-7 | PROPOSE FIX | "+4% … −7%"; "between 0.3 and 2.5 µm". |
| codebase-details-1-8 | PROPOSE FIX | The four constants without a field are named. |
| codebase-details-1-9, -10, -11 | PROPOSE FIX | Stated in the model description and the limits. |
| codebase-details-1-13 | PROPOSE FIX | `leakFromPoint` now finds the area with the model itself; the entered point comes back within 1e-6 (test `leakcal`). |
| codebase-details-1-15 | PROPOSE FIX | p. 20 added to reference 1; Whyte and Shaw 1972 named in reference 21. |
| codebase-details-1-16 | PROPOSE FIX | Tables refresh when the run is paused. The other two points are artefacts of the export. |
| codebase-details-1-17 | PROPOSE FIX | One Glasgow turbulence velocity; comment on the knots corrected; the plan shows "exhaust … ACH" in every state. |
| comprehension-1-11 | PROPOSE FIX | Clock labelled "(min:s)"; the hint says the run starts at steady state. |
| comprehension-1-13 | PROPOSE FIX | Symbol list; λ for loss rates; H_r for room height; q_b for breathing rate. |
| comprehension-1-14 | PROPOSE FIX | MERV, E1, AIA, the size classes, the measure behind "most influential input", the derivation of outdoor air changes and the reason for 380 and 600 m³/h are given. |
| design-1-10 | PROPOSE FIX | Interval beside the verdict; inputs and computed rows told apart. |
| design-1-12 | PROPOSE FIX | `steady()` marks a state that is still moving after 48 h; the page says so. |
| design-1-13 | PROPOSE FIX | Listed as a choice made here. |
| style-1-17 | PROPOSE FIX, one part ESCALATE | Column names; "mock-up"; "of the gaps". "Reset" kept (above). |
| style-1-18 | PROPOSE FIX | One name each for clearance time, corridor, respirable particles, final supply filter, door cycle, city, exhaust fan, relative humidity; the driver column uses the input names. |
| style-1-19 | PROPOSE FIX | 1.2 and 12.7 without padded zeros; numerals; units on reading errors; °C. |
| style-1-20, -21, -22 | PROPOSE FIX | Calibrated or dropped as proposed. |
| style-1-23 | PROPOSE FIX | Abbreviations glossed at first use. |
| style-1-24 | PROPOSE FIX | Wording as proposed. |
| style-1-25 | PROPOSE FIX in part | The start-up of the two-way flow is explained once and referred to elsewhere; filler removed. The 40% of Mousavi stays in two places, because each serves a different section. |
| zoom-out-1-7 | DECLINE | The two calibrators answer the owner's request for values from real data; the other options are one field each. The wording about wind is corrected. |
| zoom-out-1-8 | PROPOSE FIX | Unread outputs, fields, arguments and 16 unused exports removed; the cumulative probability is now shown instead of deleted. |
| zoom-out-1-9 | PROPOSE FIX in part | `refreshAll()`, one icon rule, `Object.assign`, one list of deposition rates, `part()` without the swapped array. The bisection in `need()` and the row tables in two files stay. |
| zoom-out-1-10 | PROPOSE FIX | The table of ranges is generated from `UNC_INPUTS`; the repeated basis sentence is gone with the collapsed rows. |
| zoom-out-1-11 | PROPOSE FIX in part | The restore through `window.claude.hot` is removed: the runtime contract promises only `claude.use`. `tests/run_all.sh` runs every check. The preview branch of `build.py` stays, because the tests load it. A door-cycle scenario is a new feature and is not added. |

## Counts

Accepted fixes: 70 (some in part). Contested: 1 part (design-1-9). Escalated: 8 items or parts. Declined: 5 items or parts. Unaddressed: 0.
