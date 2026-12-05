# Hospital Airflow Simulator

![The simulator three minutes after the exhaust fan has stopped, with an anteroom](docs/screenshot.png)

A browser model of one negative-pressure isolation room for airborne infection (an AII room), the corridor outside it and, if chosen, an anteroom between the two. It answers one question: does the room keep a patient's aerosol out of the corridor, and what changes when the exhaust fan stops or a door opens?

The page is a single file, `index.html`, with no dependencies apart from two web fonts. Open it in a browser, or publish the repository with GitHub Pages as described below. It is a simplified model for educational and portfolio purposes: a mathematical simulation of an idealised room, not a basis for design or clinical decisions.

## What is in the model

- Two or three zones (room, corridor, optional anteroom) with the outdoors and the air-handling unit as boundaries.
- Leakage paths as orifices; the pressures follow from the mass balances at every step.
- The open door after Lidwell (1977): two-way flow from temperature difference and turbulence, with the air carried by the door leaf and by a person passing.
- Transport of infectious aerosol (quanta), particles in six size classes and CO₂, with a mixing factor, measured deposition rates and filter efficiencies. Humidity comes from a moisture balance; the room temperature is a set point.
- Infection probability from the Wells–Riley relation.
- Criteria of the CDC guideline (2003, updated 2019) and ASHRAE Standard 170 side by side.
- Outdoor conditions for Istanbul, Warsaw and Nairobi, each in its coolest and its warmest month.
- A comparison with published measurements, row by row, and an uncertainty analysis (Latin hypercube, 400 runs).

Equations, assumptions, limits and the 41 references are on the page itself, under "Model and references".

## Files

| Path | Content |
|---|---|
| `index.html` | The built page. This is the file a browser or GitHub Pages serves. |
| `model.js` | The model: flows, pressures, transport, criteria, tests, validation rows, uncertainty. Runs in the browser and in Node. |
| `src/body.html`, `src/styles.css`, `src/ui.js` | The page: markup, styles, and the code that draws the plan, the charts and the tables. |
| `build.py` | Joins the four files into `index.html`. |
| `tests/` | Checks, see below. |
| `tools/page_text.js` | Writes the text of the rendered page to `review/page.md`. |
| `review/` | The page text as reviewed, the notes of the first design pass and the project note (in Turkish). |
| `notes/` | The design note, the work plan and the record of decisions for version 6. |
| `goldfish_review_report.md` | The review of December 2026: every finding and what was done about it. |
| `docs/screenshot.png` | The picture above. |

## Publishing on GitHub

1. Create a repository and put the contents of this folder into it: on github.com with "Add file", "Upload files", or with `git init`, a commit and a push.
2. In the repository open Settings, then Pages. Choose "Deploy from a branch", the branch `main` and the folder `/ (root)`, and save.
3. A minute or so later the page is at `https://<user>.github.io/<repository>/`.

`index.html` is committed so that nothing has to be built on GitHub. The empty file `.nojekyll` tells GitHub Pages to serve the files as they are.

## Build

```
python3 build.py
```

Python 3 is all it needs. The result is `index.html`; `dist/preview.html` is the copy the tests open. After a change to `model.js` or to anything under `src/`, run the build and commit `index.html` together with the change.

## Checks

```
sh tests/run_all.sh
```

This needs Node 18 or later with Playwright (`npm install playwright`), a Chrome or Chromium (set `CHROME` to its path if it is not `/usr/bin/google-chrome`), and Python with NumPy and SciPy.

| Check | What it covers |
|---|---|
| `test_model.js` | The 60 tests that also run on the page: analytic cases, tabulated values, conservation, the anteroom, CDC Table B.1. |
| `regress_model.js` | Defects found in the December 2026 audit, the clearance time with an anteroom, and one exit of a person against a hand calculation. |
| `golden.js` | Without an anteroom the model must return the numbers of version 5 (240 values in `golden_v5.json`). |
| `crosscheck.py` | A second implementation in Python by other numerical routes, compared over 16 parameter sets and 46 scenario stages, three of the sets with an anteroom. |
| `regress_ui.js` | The scenario countdown, the uncertainty flags, the caution state, the switch between the two layouts, the closed sections and their links, and the fit of the first screen at 1366 × 768. |
| `fuzz.js` | Random valid inputs must give no exception and no non-finite number anywhere on the page. |
| `stress.js` | Edge cases: sealed room, no supply, door open without a temperature difference, an anteroom without leakage, calibration inputs. |
| `dom_audit.js` | Seven window sizes, sections closed and open, with and without the anteroom: labels, ids, no sideways scroll, no text cut off. |

`batch.js`, `phone.js`, `shot.js` and `user_state.js` take screenshots for looking at; they are not part of `run_all.sh`.

## Limits

The model has no flow pattern inside the room, and its fans deliver a constant flow. With the doors closed and the room negative it lets no room air reach the corridor at all, which real rooms do not quite achieve. What an anteroom keeps back per passage is a model result: no measurement was found to test it against. The model is not calibrated to any particular room. The full list is on the page under "Assumptions and limits".
