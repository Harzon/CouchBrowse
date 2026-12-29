# CouchBrowse

A web browser you can use with a controller. CouchBrowse is an Electron (Chromium) browser designed to be driven with a game controller on a TV or big screen, while still working with a mouse and keyboard.

![Home screen with the on-screen keyboard open](screenshots/home-keyboard.png)

## Screenshots

**Browse with the controller pointer**

![Search results in fullscreen with the controller pointer](screenshots/controller-pointer.png)

**Top bar with tabs, address, history and blocked count**

![Top bar shown above search results](screenshots/top-bar.png)

## Features

**Controller**
- Left stick moves the pointer, right stick scrolls, and the buttons handle clicks, tabs and navigation
- On-screen keyboard that opens when you select a text box and can use your Windows keyboard layouts, such as English and Arabic
- Controller access to the top bar and right-click menu

**Blocking**
- Ad and tracker blocking with updatable filter lists and your own custom rules
- YouTube video ad blocking
- Smart or strict pop-up blocking
- Always-blocked sites list and per-site exceptions

**Extras**
- Desktop shortcuts that open a specific site (Windows and Linux)
- Tabs and browsing history

## Controls

| Button | Action |
|---|---|
| Left stick | Move pointer |
| Right stick | Scroll |
| A | Click |
| B / LT | Back |
| RT | Forward |
| X | Space |
| Y | F key |
| LB / RB | Switch tabs |
| View | Close tab |
| Menu | Home |
| Menu + RB | Quit |
| Left stick press | Reload |
| Right stick press | Right-click |
| D-pad | Arrow keys |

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

Settings, history and logins are stored in `%APPDATA%\CouchBrowse`.

Home screen photos are from [Unsplash](https://unsplash.com).
