# CouchBrowse

A Chromium-based (Electron) web browser made for the couch: drive it with a game controller, with ad and pop-up blocking built in.

## Features

- Gamepad pointer, scrolling, tabs and an on-screen keyboard
- Ad, tracker and pop-up blocking using filter lists
- Home screen with your own sites and an Unsplash background
- History and Settings open as tabs, so they work with a controller
- Steam overlay support

## Run from source

Needs [Node.js](https://nodejs.org) 22.12 or newer.

```
npm install
npm start
```

## Build for Windows

```
npm run build
```

The app is written to `dist/CouchBrowse-win32-x64`. Keep the `LICENSE` files in that folder when you share it.

## Controller

| Button | Action |
|---|---|
| Left stick / Right stick | Pointer / scroll |
| A / B | Click / back |
| X / Y | Space (play and pause) / F key (fullscreen) |
| LB / RB | Switch tabs |
| LT / RT | Back / forward |
| View / Menu | Close tab / home |
| Left stick press / Right stick press | Reload / right-click |
| Menu + RB | Quit |

To reach the top bar while it is hidden, keep pushing the left stick up at the top edge of the screen.

## Google sign-in (optional)

No Google keys are included. To use it, save your own Desktop app client file as `%APPDATA%\CouchBrowse\google-oauth.json`.

## Data

Settings, history and logins are stored in `%APPDATA%\CouchBrowse`.

Home screen photos are from [Unsplash](https://unsplash.com).
