# My AI Avatar

[![Try it live](https://img.shields.io/badge/Try_it_live-in_your_browser-6c5ce7?style=for-the-badge)](https://sebastienpaviot.github.io/MyAIAvatar/)
[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f?style=for-the-badge)](LICENSE)

© 2026 Sébastien Paviot

A 3D avatar creator that runs **entirely on your computer**, in the browser. No image or model is sent over the internet: face, body and hand tracking use MediaPipe (WebAssembly) and the 3D rendering uses Three.js.

📖 Read the story behind the project on Medium: [I built a 3D avatar that never leaves your computer](https://medium.com/@paviot.sebastien/i-built-a-3d-avatar-that-never-leaves-your-computer-240c70aecb7e)

![Demo: an avatar made from a single photo waves, dances and talks](docs/demo.gif)

*The face in this demo is fictional: it was generated with Gemini, then turned into an avatar by My AI Avatar.*

- Scan your face with the webcam (three angles) or import photos
- Procedural head and body with your face texture, haircut gallery, colors, build and head size
- Idle, wave and dance animations, plus live webcam mirroring (head, expressions, arms, fingers)
- Speech: pick a language (English, Spanish, French, Chinese) and a female or male voice, type a text and the avatar says it with lip-sync; or lip-sync to your microphone
- Export to `.glb` (Blender, Unity, Godot…), `.png` screenshot and face texture

## Try it online

https://sebastienpaviot.github.io/MyAIAvatar/

The page is static: everything (models included) is downloaded once, then all processing happens in your browser.

The online version counts visits anonymously with [GoatCounter](https://www.goatcounter.com/): no cookies and no personal data, only the page view itself. Your photos, webcam images and avatar are never sent anywhere. The local version (`serveur.py`) doesn't count anything.

## Run locally

The webcam only works on `https://` or `http://localhost`, so locally the app is served by a tiny server:

```
python serveur.py 8765
```

Then open http://localhost:8765 (on Windows, double-click `lancer.bat`). Requires Python 3 and a recent Chrome, Edge or Firefox.

Full documentation (in French): [LISEZMOI.md](LISEZMOI.md).

## Feedback and ideas

Something broken, or a feature you would like? [Open an issue](https://github.com/SebastienPaviot/MyAIAvatar/issues/new/choose). You need a free GitHub account, and issues are public.

## License

My AI Avatar's own code is released under the [MIT license](LICENSE). The third-party components below keep their own licenses.

## Third-party

- `vendor/three`: Three.js 0.187 (MIT license)
- `vendor/mediapipe` and `models/`: MediaPipe Tasks Vision 1.3.0 and its models (Apache 2.0 license)
