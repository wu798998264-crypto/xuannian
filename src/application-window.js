const { BaseWindow, WebContentsView } = require('electron');

function createApplicationWindow(options) {
  const { webPreferences, windowsAppDetails, ...windowOptions } = options;
  // Apply the window's own AppUserModelID before Explorer first groups it.
  // In particular, do not inherit a terminal or updater's taskbar identity.
  const showAfterSetup = windowsAppDetails && windowOptions.show !== false;
  const window = new BaseWindow(showAfterSetup ? { ...windowOptions, show: false } : windowOptions);
  if (windowsAppDetails) {
    window.setAppDetails(windowsAppDetails);
    window.setSkipTaskbar(!!windowOptions.skipTaskbar);
    if (windowOptions.icon) window.setIcon(windowOptions.icon);
  }
  const applicationView = new WebContentsView({ webPreferences });
  applicationView.setBackgroundColor(options.backgroundColor || '#ffffff');
  Object.defineProperties(window, {
    webContents: { value: applicationView.webContents },
    applicationView: { value: applicationView },
  });
  window.contentView.addChildView(applicationView);
  const layout = () => {
    if (window.isDestroyed()) return;
    const [width, height] = window.getContentSize();
    applicationView.setBounds({ x: 0, y: 0, width, height });
  };
  layout();
  for (const event of ['resize', 'enter-full-screen', 'leave-full-screen']) window.on(event, layout);
  applicationView.webContents.on('page-title-updated', (_event, title) => {
    if (!window.isDestroyed()) window.setTitle(title);
  });
  window.on('closed', () => {
    if (!applicationView.webContents.isDestroyed()) applicationView.webContents.close();
  });
  if (showAfterSetup) window.show();
  return window;
}

module.exports = { createApplicationWindow };
