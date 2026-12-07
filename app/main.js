'use strict';
const {
  app, BrowserWindow, session, shell, Menu, desktopCapturer, ipcMain,
  dialog, screen, globalShortcut, systemPreferences
} = require('electron');
const path = require('path');

// LAN内でも直接つながるよう、ローカルIPの難読化(mDNS)を無効にする
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

let robot = null;
try {
  robot = require('@jitsi/robotjs');
  robot.setMouseDelay(1);
  robot.setKeyboardDelay(1);
} catch (e) {
  console.error('入力操作ライブラリを読み込めませんでした:', e && e.message);
}

const HOTKEY = 'CommandOrControl+Shift+Alt+X';
const HOTKEY_LABEL = process.platform === 'darwin' ? '⌘⇧⌥X' : 'Ctrl+Shift+Alt+X';

let mainWin = null;
let overlayWin = null;
let pickedId = null;          // 共有する画面(desktopCapturerのID)
let sharedDisplay = null;     // その画面のDisplay
let controlEnabled = false;   // 相手の操作を許可しているか(判断はこのプロセスだけが持つ)
let shareOn = false;          // 画面共有中か(表示用)
const buttonsDown = new Set();

const fromMain = (e) => !!(mainWin && !mainWin.isDestroyed() && e.sender === mainWin.webContents);

/* ================= ウィンドウ ================= */
function createWindow() {
  const win = new BrowserWindow({
    width: 980,
    height: 780,
    minWidth: 380,
    minHeight: 560,
    title: '直通',
    icon: path.join(__dirname, 'icon.png'),
    backgroundColor: '#fcfcfa',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });
  mainWin = win;

  // 画面内のリンクは既定のブラウザで開く
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) { e.preventDefault(); if (/^https?:\/\//i.test(url)) shell.openExternal(url); }
  });
  win.webContents.on('render-process-gone', () => revokeControl());
  win.on('closed', () => {
    mainWin = null; revokeControl(); shareOn = false;
    if (overlayWin && !overlayWin.isDestroyed()) overlayWin.destroy();
  });

  win.loadFile(path.join(__dirname, 'index.html'));
}

/* ================= 共有中・操作中の表示(常に最前面) ================= */
function ensureOverlay() {
  if (overlayWin && !overlayWin.isDestroyed()) return overlayWin;
  overlayWin = new BrowserWindow({
    width: 400, height: 52,
    frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, show: false, hasShadow: true,
    backgroundColor: '#1d2026',
    webPreferences: {
      preload: path.join(__dirname, 'overlay-preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  try { overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch (_) {}
  overlayWin.setMenuBarVisibility(false);
  overlayWin.loadFile(path.join(__dirname, 'overlay.html'));
  overlayWin.on('closed', () => { overlayWin = null; });
  return overlayWin;
}

function updateOverlay() {
  const active = shareOn || controlEnabled;
  if (!active) {
    if (overlayWin && !overlayWin.isDestroyed()) overlayWin.hide();
    return;
  }
  const w = ensureOverlay();
  const d = sharedDisplay || screen.getPrimaryDisplay();
  const b = d.bounds;
  w.setPosition(b.x + Math.round((b.width - 400) / 2), b.y + 10);
  const send = () => { if (!w.isDestroyed()) { w.webContents.send('overlay:state', { share: shareOn, control: controlEnabled, hotkey: HOTKEY_LABEL }); w.showInactive(); } };
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send); else send();
}

function requestStop() {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('rd:stop-request');
}
ipcMain.on('overlay:stop', (e) => { if (overlayWin && e.sender === overlayWin.webContents) requestStop(); });

/* ================= 相手の操作の許可/取り消し ================= */
function revokeControl() {
  controlEnabled = false;
  try { globalShortcut.unregister(HOTKEY); } catch (_) {}
  if (robot) {
    for (const b of buttonsDown) { try { robot.mouseToggle('up', b); } catch (_) {} }
  }
  buttonsDown.clear();
  updateOverlay();
}

/* ================= IPC(画面側から呼ばれる) ================= */
// macOS: アプリの置き場所。DMGの中や、隔離されたパスから動かすと、設定の一覧に出ない
function installLocation() {
  if (process.platform !== 'darwin') return 'ok';
  const exe = app.getPath('exe');
  if (exe.startsWith('/Volumes/')) return 'dmg';
  if (exe.includes('/AppTranslocation/')) return 'translocated';
  if (!exe.startsWith('/Applications/') && !exe.includes('/Applications/')) return 'other';
  return 'ok';
}
function currentCaps() {
  const mac = process.platform === 'darwin';
  return {
    platform: process.platform,
    input: !!robot,
    screen: mac ? systemPreferences.getMediaAccessStatus('screen') : 'granted',
    accessibility: mac ? systemPreferences.isTrustedAccessibilityClient(false) : true,
    location: installLocation()
  };
}
const SETTINGS_URLS = {
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
};
ipcMain.handle('rd:caps', (e) => (fromMain(e) ? currentCaps() : null));

// macOS: 許可を「求める」ことで、システム設定の一覧にこのアプリが載る
ipcMain.handle('rd:request-access', async (e, kind) => {
  if (!fromMain(e) || process.platform !== 'darwin') return currentCaps();
  try {
    if (kind === 'accessibility') {
      systemPreferences.isTrustedAccessibilityClient(true);
    } else if (kind === 'screen') {
      await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
    }
  } catch (_) {}
  return currentCaps();
});
ipcMain.handle('rd:open-settings', (e, kind) => {
  if (!fromMain(e) || process.platform !== 'darwin' || !SETTINGS_URLS[kind]) return false;
  shell.openExternal(SETTINGS_URLS[kind]);
  return true;
});

ipcMain.handle('rd:list-screens', async (e) => {
  if (!fromMain(e)) return [];
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 360, height: 225 }, fetchWindowIcons: false });
  return sources.map((s) => ({
    id: s.id,
    name: s.name,
    thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : ''
  }));
});

ipcMain.handle('rd:pick-screen', async (e, id) => {
  if (!fromMain(e)) throw new Error('denied');
  const sources = await desktopCapturer.getSources({ types: ['screen'] });
  const idx = sources.findIndex((s) => s.id === id);
  if (idx < 0) throw new Error('no such screen');
  const displays = screen.getAllDisplays();
  const s = sources[idx];
  sharedDisplay = displays.find((d) => String(d.id) === String(s.display_id)) || displays[idx] || screen.getPrimaryDisplay();
  pickedId = s.id;
  shareOn = true;
  return { width: sharedDisplay.size.width, height: sharedDisplay.size.height };
});

ipcMain.on('rd:indicator', (e, s) => {
  if (!fromMain(e)) return;
  shareOn = !!(s && s.share);
  if (!shareOn) revokeControl();
  updateOverlay();
});

ipcMain.handle('rd:revoke', (e) => { if (fromMain(e)) revokeControl(); return true; });

// 相手の操作を許可するかどうか(macOSは確認ダイアログで本人が決める。Windowsは自動で許可)
ipcMain.handle('rd:ask-control', async (e) => {
  if (!fromMain(e)) return false;
  if (!robot) {
    await dialog.showMessageBox(mainWin, { type: 'info', message: 'このPCでは操作の受け付けに対応していません', buttons: ['OK'] });
    return false;
  }
  if (!shareOn || !sharedDisplay) return false;
  if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(true)) {
    const r2 = await dialog.showMessageBox(mainWin, {
      type: 'info', buttons: ['設定を開く', 'OK'], defaultId: 0, cancelId: 1, noLink: true,
      message: 'アクセシビリティの許可が必要です',
      detail: 'システム設定の「プライバシーとセキュリティ」→「アクセシビリティ」で、直通をオンにしてから、もう一度お試しください。'
    });
    if (r2.response === 0) shell.openExternal(SETTINGS_URLS.accessibility);
    return false;
  }
  // Windowsでは毎回の確認ダイアログを出さず、そのまま許可する(操作中は停止ボタンと
  // HOTKEY が常に出る)。macOSは従来どおり、本人が確認ダイアログで決める。
  if (process.platform !== 'win32') {
    const r = await dialog.showMessageBox(mainWin, {
      type: 'warning',
      buttons: ['許可しない', '許可する'],
      defaultId: 0, cancelId: 0, noLink: true,
      title: '操作の許可',
      message: '相手がこのPCの操作を求めています',
      detail: '許可すると、相手があなたのマウスとキーボードを操作できます。\n操作中は画面上部に停止ボタンが表示され、' + HOTKEY_LABEL + ' でもいつでも止められます。\n信頼できる相手のときだけ許可してください。'
    });
    if (r.response !== 1) return false;
  }
  controlEnabled = true;
  try { globalShortcut.register(HOTKEY, requestStop); } catch (_) {}
  updateOverlay();
  return true;
});

/* ================= 入力の再現 ================= */
const clamp = (v, lo, hi) => (typeof v === 'number' && isFinite(v)) ? Math.min(hi, Math.max(lo, v)) : null;

function toScreenPoint(nx, ny) {
  const x = clamp(nx, 0, 1), y = clamp(ny, 0, 1);
  if (x === null || y === null || !sharedDisplay) return null;
  const b = sharedDisplay.bounds;
  const p = { x: Math.round(b.x + x * (b.width - 1)), y: Math.round(b.y + y * (b.height - 1)) };
  if (process.platform === 'darwin') return p;       // macOSはポイント単位のまま
  try { return screen.dipToScreenPoint(p); } catch (_) { return p; } // Windows/Linuxは物理ピクセルへ
}

const KEYMAP = {
  Enter: 'enter', NumpadEnter: 'enter', Escape: 'escape', Backspace: 'backspace', Tab: 'tab', Space: 'space',
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Delete: 'delete', Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown', Insert: 'insert',
  ContextMenu: 'menu', CapsLock: 'capslock', PrintScreen: 'printscreen',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Backquote: '`',
  Backslash: '\\', IntlBackslash: '\\', IntlYen: '\\', Comma: ',', Period: '.', Slash: '/'
};
function keyFromCode(c) {
  if (typeof c !== 'string' || c.length > 20) return null;
  if (KEYMAP[c]) return KEYMAP[c];
  let m;
  if ((m = /^Key([A-Z])$/.exec(c))) return m[1].toLowerCase();
  if ((m = /^(?:Digit|Numpad)([0-9])$/.exec(c))) return m[1];
  if ((m = /^F([1-9]|1[0-2])$/.exec(c))) return 'f' + m[1];
  return null;
}
const BUTTONS = ['left', 'middle', 'right'];

function scrollFor(dx, dy, dm) {
  const k = dm === 1 ? 16 : dm === 2 ? 400 : 1; // 行/ページ単位をピクセル相当へ
  dx = (clamp(dx, -5000, 5000) || 0) * k; dy = (clamp(dy, -5000, 5000) || 0) * k;
  const lim = (v) => Math.max(-2400, Math.min(2400, Math.round(v)));
  if (process.platform === 'win32') return [lim(-dx * 1.2), lim(-dy * 1.2)];
  if (process.platform === 'darwin') return [lim(-dx), lim(-dy)];
  const clicks = (v) => (v === 0 ? 0 : -Math.sign(v) * Math.max(1, Math.round(Math.abs(v) / 100)));
  return [clicks(dx), clicks(dy)];
}

function inject(e) {
  if (!controlEnabled || !robot || !e || typeof e !== 'object') return;
  switch (e.t) {
    case 'm': {
      const p = toScreenPoint(e.x, e.y); if (!p) return;
      if (buttonsDown.size) robot.dragMouse(p.x, p.y); else robot.moveMouse(p.x, p.y);
      break;
    }
    case 'd': case 'u': {
      const b = BUTTONS[e.b]; const p = toScreenPoint(e.x, e.y);
      if (!b || !p) return;
      robot.moveMouse(p.x, p.y);
      if (e.t === 'd') { buttonsDown.add(b); robot.mouseToggle('down', b); }
      else { buttonsDown.delete(b); robot.mouseToggle('up', b); }
      break;
    }
    case 'w': {
      const p = toScreenPoint(e.x, e.y); if (p) robot.moveMouse(p.x, p.y);
      const [sx, sy] = scrollFor(e.dx, e.dy, e.dm);
      if (sx || sy) robot.scrollMouse(sx, sy);
      break;
    }
    case 'k': {
      const key = keyFromCode(e.c); if (!key) return;
      const mods = [];
      const m = e.m && typeof e.m === 'object' ? e.m : {};
      let ctrl = !!m.c, meta = !!m.m;
      if (/^[a-z0-9]$/.test(key)) { // OS間でショートカットの修飾キーを読み替える(Ctrl⇄Command)
        if (e.swap === 'c2m' && ctrl && !meta) { ctrl = false; meta = true; }
        else if (e.swap === 'm2c' && meta && !ctrl) { meta = false; ctrl = true; }
      }
      if (ctrl) mods.push('control');
      if (m.s) mods.push('shift');
      if (m.a) mods.push('alt');
      if (meta) mods.push('command');
      robot.keyTap(key, mods);
      break;
    }
    case 's': {
      if (typeof e.s !== 'string') return;
      const s = e.s.slice(0, 64);
      if (s) robot.typeString(s);
      break;
    }
  }
}
ipcMain.on('rd:input', (e, evt) => { if (fromMain(e)) { try { inject(evt); } catch (err) { console.error('input failed', err && err.message); } } });

/* ================= 起動 ================= */
app.whenReady().then(() => {
  // クリップボードの貼り付けボタンを許可する
  // 許可するのはクリップボードと、メイン画面(file://)からの画面キャプチャだけ。
  // 画面キャプチャの中身は、下のsetDisplayMediaRequestHandlerで本人が選んだ画面に限る。
  const isOwnPage = (details) => {
    const u = (details && (details.requestingUrl || details.securityOrigin)) || '';
    return u.startsWith('file://');
  };
  const allowed = (permission, details) =>
    permission === 'clipboard-read' || permission === 'clipboard-sanitized-write' ||
    (permission === 'display-capture' && isOwnPage(details));
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => cb(allowed(permission, details)));
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) =>
    allowed(permission, Object.assign({ securityOrigin: origin }, details)));

  // 画面共有は、本人が選んだ画面だけを、メイン画面からのときだけ渡す
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const url = request.frame && request.frame.url;
      if (!url || !url.startsWith('file://') || !pickedId) return callback({});
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      const s = sources.find((x) => x.id === pickedId);
      if (!s) return callback({});
      callback({ video: s });
    } catch (_) { callback({}); }
  }, { useSystemPicker: false });

  // macOSはEditメニューがないとCmd+C/Vが効かないため、最小のメニューを付ける
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else {
    Menu.setApplicationMenu(null);
  }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch (_) {} });
app.on('window-all-closed', () => { app.quit(); });
