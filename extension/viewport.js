export class Viewports {
  leases = new Map();

  constructor(chrome, browser) {
    this.chrome = chrome;
    this.browser = browser;
    chrome.debugger?.onDetach?.addListener((source) => {
      if (!source.sessionId) this.leases.delete(source.tabId);
    });
  }

  async set(command, tab) {
    if (!/^https?:\/\//.test(tab.url || ''))
      throw new Error('Navigate this owned tab to a website before setting its viewport.');
    const { mode, width = 390, height = 844, deviceScaleFactor = 3, touch = true } = command.args;
    if (!['mobile', 'desktop'].includes(mode))
      throw new Error('Choose mobile or desktop viewport mode.');
    if (
      mode === 'mobile' &&
      (!Number.isInteger(width) ||
        width < 240 ||
        width > 2560 ||
        !Number.isInteger(height) ||
        height < 240 ||
        height > 2560 ||
        !Number.isFinite(deviceScaleFactor) ||
        deviceScaleFactor < 1 ||
        deviceScaleFactor > 4 ||
        typeof touch !== 'boolean')
    )
      throw new Error('Invalid mobile viewport dimensions, density or touch setting.');

    let lease = this.leases.get(tab.id);
    if (!this.browser.debuggers.valid(lease)) {
      this.leases.delete(tab.id);
      lease = await this.browser.debuggers.acquire(command, tab.id);
    }
    const send = async (method, params) => {
      this.browser.assert(command);
      if (!this.browser.debuggers.valid(lease))
        throw new Error('Viewport debugger detached. Take a fresh snapshot before retrying.');
      return this.chrome.debugger.sendCommand({ tabId: tab.id }, method, params);
    };
    try {
      if (mode === 'mobile') {
        await send('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor,
          mobile: true,
          screenWidth: width,
          screenHeight: height,
          screenOrientation: {
            type: width > height ? 'landscapePrimary' : 'portraitPrimary',
            angle: width > height ? 90 : 0,
          },
        });
        await send('Emulation.setTouchEmulationEnabled', {
          enabled: touch,
          maxTouchPoints: touch ? 5 : 1,
        });
        this.browser.assert(command);
        this.leases.set(tab.id, lease);
      } else {
        await send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await send('Emulation.clearDeviceMetricsOverride', {});
        this.leases.delete(tab.id);
        await this.browser.debuggers.release(lease);
      }
    } catch (error) {
      // Roll back partially applied emulation without disturbing other debugger leases.
      if (this.browser.debuggers.valid(lease)) {
        await this.chrome.debugger
          .sendCommand({ tabId: tab.id }, 'Emulation.setTouchEmulationEnabled', { enabled: false })
          .catch(() => {});
        await this.chrome.debugger
          .sendCommand({ tabId: tab.id }, 'Emulation.clearDeviceMetricsOverride', {})
          .catch(() => {});
      }
      this.leases.delete(tab.id);
      await this.browser.debuggers.release(lease);
      throw error;
    } finally {
      this.browser.documents.delete(tab.id);
      this.browser.frameDocuments.delete(tab.id);
    }
    return {
      tabID: tab.id,
      mode,
      ...(mode === 'mobile' ? { width, height, deviceScaleFactor, touch } : {}),
      readPageRequired: true,
    };
  }
}
