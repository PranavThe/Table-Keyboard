# Table keyboard

Type on a plain table. A camera propped in front of your hands watches your fingers on an
imaginary MacBook Pro 14-inch keyboard and works out what you are typing.

Everything runs in the browser, in one file (`index.html`). Nothing you film or type leaves
your device; the page only downloads Google's hand-tracking model the first time.

## Use it

**On a Mac:** open `index.html` in Chrome or Safari. For the camera, prop your iPhone in front of
your hands and pick it as the camera (Continuity Camera) in Settings, Camera.

**On a phone:** the page has to come from an `https://` address (phones block the camera on
local files), for example GitHub Pages for this repository.

Setup:

1. Prop the phone sideways, 30 to 40 cm in front of where your hands will be, screen facing you.
   Lift it a little (a book or a stand) and tilt it down so it sees both hands.
2. Plain table, good light.
3. Press **Start**, allow the camera, and the microphone if you want it (it hears each tap, which
   makes presses more reliable).
4. **Calibrate**: rest your fingers on the home row (A S D F, J K L ;), hold still, then the top
   row (Q W E R, U I O P), then the bottom row (Z X C V, M , . /).
5. Type. Tap a thumb for space. Suggestions above the keyboard fix the last word if autocorrect
   guessed wrong.

## How it works

1. **Hands.** MediaPipe's hand tracker finds 21 points on each hand in every camera frame.
2. **Where the keys are.** Calibration gives fingertip positions on three known rows. From those,
   the app works out the mapping from camera pixels to positions on the table (a homography),
   so any fingertip can be placed on the keyboard. The keyboard is drawn back onto the camera
   picture with the same mapping.
3. **Presses.** For each finger the app follows how far the fingertip sits below the knuckles.
   A press is a quick downward stroke that stops suddenly (it hit the table). Fingers that move
   along with the pressing finger, and fingers settling back after a press, are told apart by
   size and speed. With the microphone on, each click on the table says *when* a press happened
   and the camera says *which* finger it was.
4. **Keys.** Each press gets a probability for every key, from where the fingertip landed and
   which finger pressed (touch typing gives each finger its own keys).
5. **Words.** When you tap space, a 25,000-word dictionary picks the most likely word, allowing
   for missed presses, extra presses, swapped letters and a missed space. A per-finger offset is
   learned from every word, so the keyboard follows your hands as they drift.

## Tuning

Settings has sliders for press and microphone sensitivity and a **Show finger signals** view.
**Save the last 2 minutes of hand data** downloads a recording; `node tests/replay.js file.json`
replays it through the engine with other settings.

## Code

- `src/core.js`: layout, calibration, press detection, microphone clicks, autocorrect (no browser APIs)
- `src/app.js`, `src/page.html`, `src/style.css`: camera, tracker, drawing, controls
- `src/words.txt`: word list built by `tools/build_dict.py` from Peter Norvig's word counts
  (Google Web Trillion Word Corpus, MIT) with swear words left out using Josh Kaufman's
  google-10000-english lists. For personal and research use.
- `python3 tools/build.py` puts it all into `index.html`.

Tests (Node 18+): `npm test` runs unit checks and a simulated typist (a virtual camera filming
virtual hands typing sentences). `node tests/diagnose.js [--mic]` breaks errors down by cause.
`node tests/browser.js [fake-camera.y4m]` runs the real page in Chromium through Playwright.
