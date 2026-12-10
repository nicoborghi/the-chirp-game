# The Chirp Game

A classroom game about gravitational waves, in Italian, English, French, German and Spanish. Pick a pair of compact objects, listen to its chirp and copy it with your voice. The game draws both spectrograms and scores how alike they are. Every attempt is kept, so the class can listen again from the leaderboard.

## Run offline

    python3 build.py
    python3 -m http.server 8000 --bind 127.0.0.1 --directory dist

Open <http://127.0.0.1:8000/> and allow the microphone. The GitHub Pages version also works offline after one online visit.

## Publish

In **Settings → Pages**, set the source to **GitHub Actions** and push to `main`. The workflow tests, builds and deploys `dist`.

## Model

The chirp follows the inspiral, merger and ringdown of a non-spinning binary. Six parameters were fitted to IMRPhenomXAS for mass ratios 1 to 13. The fit matches frequency within 9 % rms and amplitude within 0.08 of the peak. The remnant's ringdown frequency and damping time come from numerical-relativity fits. Every pair plays its last 1200 M before merger with one uniform time stretch, so the time–frequency track keeps its real shape. Frequency is mapped to a voice range and loudness is compressed. Neutron-star endings are schematic. The score compares the shape and rise of the pitch track and allows for register and tempo. Background: [The basic physics of the binary black hole merger GW150914](https://dcc.ligo.org/public/0126/P1600161/016/BBHBasicsANDPFullAuth.pdf).

## Privacy

Names, scores and recordings stay in the browser. **New session** deletes them.

## Tests

    node --test

Fonts: Audiowide and JetBrains Mono, under the SIL Open Font License (`fonts/`).
