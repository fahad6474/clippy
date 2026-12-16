# Reelo browser extension (private build)

Records a tab, window or screen, keeps your cursor path (for auto-zoom in Studio), and sends the
recording to **your** Reelo account. Not published to the Chrome Web Store — load it manually.

## Install
1. Download `reelo-extension.zip` from the Reelo library (sidebar → "Get the Chrome extension") and unzip it.
2. Open `chrome://extensions`, switch on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder.
4. Pin the Reelo icon. It opens your Reelo library once — sign in there; the extension connects to
   that same account automatically (the popup shows "Connected as …").

## Use
- Click the icon → pick **Screen**, **Camera** or **Screen + cam**. In the recorder tab choose devices and start.
- A glass control bar on the left has icon buttons for pause, restart, mute, camera on/off, discard and stop; the extension icon controls it too.
- When you stop: **Edit in Studio**, **Upload & copy link**, or **Download**.
- Cursor tracking for auto-zoom works when you record a *browser tab* (pick the tab you started from).

## Account
The extension copies your signed-in Reelo session from the Reelo site, refreshes it when needed and
only sends it to Reelo. **Disconnect account** in the popup removes it. To point at another deployment,
edit `config.js` and the hosts in `manifest.json`, then rebuild the zip with `scripts/pack-extension.sh`.
