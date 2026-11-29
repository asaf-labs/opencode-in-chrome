(() => {
  if (
    globalThis.__opencodeChrome?.version === 11 &&
    globalThis.__opencodeChrome.runtimeRevision === globalThis.__opencodeChromeRevision
  )
    return;
  globalThis.__opencodeChrome?.dispose?.();
  globalThis.__opencodeChrome?.setEnabled?.(false);
  let refs = new Map(),
    refCounter = 0,
    snapshotURL;
  let snapshotRevision = 0;
  const documentID = crypto.randomUUID();
  let controlHost, controlShadow, cursor, target, status, indicator, toggle, panel, idleTimer;
  let indicatorHidden = false;
  function setIndicatorHidden(value) {
    indicatorHidden = !!value;
    if (indicatorHidden && indicator) indicator.hidden = true;
  }
  let enabled = true,
    cursorShown = false,
    controlRevision = 0;
  let cursorX = 0,
    cursorY = 0,
    cursorMotion;
  const cancelledActions = new Set();
  let focusRevision = 0,
    focusObservation;
  const changedFocus = () => {
    focusRevision++;
  };
  document.addEventListener('focusin', changedFocus, true);
  document.addEventListener('focusout', changedFocus, true);
  window.addEventListener('blur', changedFocus);

  function focusedElement() {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    return element && !element.matches('iframe,frame') ? element : null;
  }

  function editable(element) {
    if (element.closest('[aria-readonly="true"]')) return false;
    return (
      element.isContentEditable ||
      (element.matches('input,textarea') &&
        !element.readOnly &&
        ![
          'checkbox',
          'radio',
          'file',
          'submit',
          'reset',
          'button',
          'hidden',
          'range',
          'color',
          'date',
          'datetime-local',
          'month',
          'week',
          'time',
        ].includes(element.type))
    );
  }

  function editorState(element) {
    if (element.type === 'password')
      return [element.selectionStart, element.selectionEnd, element.selectionDirection];
    if (element.matches('input,textarea'))
      return [
        element.value,
        element.selectionStart,
        element.selectionEnd,
        element.selectionDirection,
      ];
    if (element.isContentEditable) {
      const selection = window.getSelection();
      return [
        element.textContent,
        selection?.anchorNode,
        selection?.anchorOffset,
        selection?.focusNode,
        selection?.focusOffset,
      ];
    }
    return [];
  }

  function focusSnapshot() {
    focusObservation = undefined;
    const element = focusedElement();
    if (
      !document.hasFocus() ||
      !element ||
      disabled(element) ||
      element.getRootNode() === controlShadow
    )
      return null;
    focusObservation = {
      token: crypto.randomUUID(),
      element,
      revision: focusRevision,
      editorState: editorState(element),
    };
    return {
      token: focusObservation.token,
      tag: element.tagName.toLowerCase(),
      type: element.type || null,
      role: element.getAttribute('role'),
      label: element === document.body ? 'Document' : label(element),
      editable: editable(element),
    };
  }
  function setEnabled(value) {
    if (enabled !== value) controlRevision++;
    enabled = value;
    if (!value) {
      stopCursorMotion();
      focusObservation = undefined;
      controlHost?.remove();
      clearTimeout(idleTimer);
      return;
    }
    if (controlHost?.isConnected) return;
    stopCursorMotion();
    controlHost = document.createElement('div');
    controlHost.id = 'opencode-agent-overlay';
    controlHost.style.cssText =
      'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;';
    controlShadow = controlHost.attachShadow({ mode: 'open' });
    // This is static extension UI; no page text is inserted as HTML.
    controlShadow.innerHTML = `
      <style>
        :host { pointer-events:none; }
        * { box-sizing:border-box; pointer-events:none!important; }
        [hidden] { display:none!important; }
        .indicator { position:fixed; top:10px; right:10px; color:#ffedd5; font:600 12px/1.4 system-ui,sans-serif; }
        .indicator button { pointer-events:auto!important; cursor:pointer; color:inherit; font:inherit;
          border:1px solid #fb923c; background:#24170ff2; }
        .toggle { width:24px; height:24px; border-radius:50%; display:grid; place-items:center; padding:0; margin-left:auto; }
        .panel { margin-top:6px; padding:10px; max-width:240px; border:1px solid #fb923c;
          border-radius:8px; background:#24170ff2; box-shadow:0 2px 12px #0004; }
        .panel button { display:block; margin-top:8px; padding:4px 8px; border-radius:5px; }
        .dot { width:8px; height:8px; border-radius:50%; background:#fb923c; box-shadow:0 0 0 4px #fb923c25; }
        .cursor { position:fixed; top:0; left:0; opacity:0; transform:translate3d(50vw,50vh,0);
          transition:opacity 150ms; filter:drop-shadow(0 2px 3px #0005); }
        .cursor svg { display:block; width:28px; height:34px; overflow:visible; }
        .cursor-label { position:absolute; top:29px; left:19px; padding:3px 7px; border-radius:5px;
          color:#fff; background:#c2410c; font:600 11px/1.2 system-ui,sans-serif; white-space:nowrap; }
        .target { position:fixed; border:2px solid #fb923c; border-radius:6px; background:#fb923c18;
          box-shadow:0 0 0 4px #fb923c15; opacity:0; transition:opacity 150ms; }
        .ring { position:absolute; top:-14px; left:-14px; width:32px; height:32px; border:2px solid #fb923c;
          border-radius:50%; background:#fb923c22; opacity:0; }
        .pulse { animation:pulse 600ms ease-out; }
        @keyframes pulse { 0% { opacity:1; transform:scale(.6); } 100% { opacity:0; transform:scale(2); } }
      </style>
      <div class="indicator" hidden>
        <button class="toggle" type="button" aria-label="OpenCode activity" aria-expanded="false" aria-controls="opencode-status"><span class="dot"></span></button>
        <div class="panel" id="opencode-status" hidden><span class="status" role="status"></span><button class="hide" type="button">Hide for this tab</button></div>
      </div>
      <div class="target" aria-hidden="true"></div>
      <div class="cursor" aria-hidden="true"><span class="ring"></span>
        <svg viewBox="0 0 28 34"><path d="M2 2 L2 26 L8.5 20 L14 31 L19 28.5 L13.5 18 L23 18 Z" fill="#f97316" stroke="#fff7ed" stroke-width="2" stroke-linejoin="round"/></svg>
        <span class="cursor-label">OpenCode</span>
      </div>`;
    cursor = controlShadow.querySelector('.cursor');
    target = controlShadow.querySelector('.target');
    status = controlShadow.querySelector('.status');
    indicator = controlShadow.querySelector('.indicator');
    toggle = controlShadow.querySelector('.toggle');
    panel = controlShadow.querySelector('.panel');
    toggle.onclick = () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
      scheduleIdle(panel.hidden ? 1800 : 8000);
    };
    controlShadow.querySelector('.hide').onclick = () => {
      setIndicatorHidden(true);
      void globalThis.chrome?.runtime
        ?.sendMessage?.({ type: 'hide-activity-indicator' })
        ?.catch(() => {});
    };
    document.documentElement.append(controlHost);
    cursorShown = false;
    cursorX = innerWidth / 2;
    cursorY = innerHeight / 2;
  }
  function stopCursorMotion() {
    const motion = cursorMotion;
    cursorMotion = undefined;
    try {
      motion?.cancel();
    } catch {}
  }
  function easeCursor(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2;
  }
  function bezierPoint([p0, p1, p2, p3], t) {
    const u = 1 - t;
    return {
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    };
  }
  function cursorPosition() {
    try {
      const rect = cursor.getBoundingClientRect();
      if (Number.isFinite(rect.left) && Number.isFinite(rect.top))
        return cursorPoint(rect.left, rect.top);
    } catch {}
    return cursorPoint(cursorX, cursorY);
  }
  function cursorPoint(x, y) {
    return {
      x: Math.max(4, Math.min(Math.max(4, innerWidth - 32), x)),
      y: Math.max(4, Math.min(Math.max(4, innerHeight - 38), y)),
    };
  }
  function moveCursor(x, y) {
    ({ x, y } = cursorPoint(x, y));
    const from = cursorPosition();
    stopCursorMotion();
    cursorX = x;
    cursorY = y;
    cursor.style.transform = `translate3d(${x}px,${y}px,0)`;
    const dx = x - from.x,
      dy = y - from.y,
      distance = Math.hypot(dx, dy);
    if (
      distance < 1 ||
      typeof cursor.animate !== 'function' ||
      globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    )
      return;
    const bend = Math.min(80, distance * 0.2);
    const control = (share) =>
      cursorPoint(
        from.x + dx * share - (dy / distance) * bend,
        from.y + dy * share + (dx / distance) * bend,
      );
    const points = [from, control(0.3), control(0.7), { x, y }];
    const duration = 240;
    try {
      const keyframes = [];
      for (let i = 0; i <= 24; i++) {
        const sampled = bezierPoint(points, easeCursor(i / 24));
        const point = cursorPoint(sampled.x, sampled.y);
        keyframes.push({ transform: `translate3d(${point.x}px,${point.y}px,0)` });
      }
      const animation = cursor.animate(keyframes, { duration, easing: 'linear' });
      cursorMotion = animation;
      animation.onfinish = () => {
        if (cursorMotion === animation) cursorMotion = undefined;
      };
    } catch {
      cursorMotion = undefined;
    }
  }
  function activity(label) {
    if (!enabled) return;
    setEnabled(true);
    status.textContent = `OpenCode · ${label}`;
    indicator.hidden = indicatorHidden || globalThis.top !== globalThis.self;
    scheduleIdle();
  }
  function scheduleIdle(delay = 1800) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      indicator.hidden = true;
      panel.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      target.style.opacity = '0';
      cursor.style.opacity = '0';
      cursorShown = false;
      stopCursorMotion();
    }, delay);
  }
  async function pointAt(element, label, commandID) {
    if (!enabled) throw new Error('Browser access is disabled.');
    const revision = controlRevision;
    activity(label);
    const rect = element.getBoundingClientRect();
    const x = Math.max(4, Math.min(innerWidth - 32, rect.left + rect.width / 2));
    const y = Math.max(4, Math.min(innerHeight - 38, rect.top + rect.height / 2));
    if (!cursorShown) {
      cursor.style.opacity = '1';
      cursorShown = true;
    }
    moveCursor(x, y);
    Object.assign(target.style, {
      left: `${rect.left - 3}px`,
      top: `${rect.top - 3}px`,
      width: `${rect.width + 6}px`,
      height: `${rect.height + 6}px`,
      opacity: '1',
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (commandID && cancelledActions.has(commandID))
      throw new Error('Browser action cancelled before execution.');
    if (!enabled || revision !== controlRevision)
      throw new Error('Browser access was disabled before the action.');
    const ring = controlShadow.querySelector('.ring');
    ring.classList.remove('pulse');
    void ring.offsetWidth;
    ring.classList.add('pulse');
  }
  setEnabled(true);
  const interactiveRoles = [
    'button',
    'link',
    'checkbox',
    'radio',
    'switch',
    'option',
    'combobox',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'tab',
    'textbox',
    'searchbox',
    'treeitem',
    'spinbutton',
    'slider',
  ];
  const interactiveSelector = [
    'a[href]',
    'button',
    'input',
    'textarea',
    'select',
    'summary',
    '[tabindex]:not([tabindex="-1"])',
    'label',
    '[contenteditable="true"]',
    ...interactiveRoles.map((role) => `[role~="${role}"]`),
  ].join(',');
  const popupSelector = '[role~="listbox"],[role~="menu"],[role~="dialog"],[aria-modal="true"]';
  const text = (element) =>
    (element?.innerText || element?.textContent || '').replace(/\s+/g, ' ').trim();
  function label(element) {
    const labelledBy = (element.getAttribute('aria-labelledby') || '')
      .split(/\s+/)
      .map((id) => text(document.getElementById(id)))
      .filter(Boolean)
      .join(' ');
    return (
      labelledBy ||
      element.getAttribute('aria-label') ||
      [...(element.labels || [])].map(text).filter(Boolean).join(' ') ||
      text(element) ||
      element.placeholder ||
      element.name ||
      ''
    ).slice(0, 300);
  }
  function disabled(element) {
    return element.matches(':disabled') || !!element.closest('[aria-disabled="true"],[inert]');
  }
  function visible(element) {
    const style = getComputedStyle(element);
    return (
      element.getClientRects().length > 0 &&
      !element.closest('[hidden]') &&
      style.visibility !== 'hidden' &&
      style.display !== 'none'
    );
  }
  function frameContext() {
    const framePath = [];
    let current = window;
    while (current !== window.top) {
      const parent = current.parent;
      let index = -1;
      // WindowProxy identity and indexed frames are accessible across origins;
      // do not inspect another frame's DOM or trust page-supplied routing data.
      for (let i = 0; i < parent.length; i++) {
        if (parent.frames[i] === current) {
          index = i;
          break;
        }
      }
      if (index < 0 || framePath.length >= 32)
        throw new Error('Could not resolve frame ancestry safely.');
      framePath.unshift(index);
      current = parent;
    }
    return { documentID, framePath, viewportWidth: innerWidth, viewportHeight: innerHeight };
  }
  function projectFramePoint(args) {
    if (!enabled || cancelledActions.has(args.commandID) || args.documentID !== documentID) {
      throw new Error('Containing frame changed or browser access stopped.');
    }
    const context = frameContext();
    if (JSON.stringify(context.framePath) !== JSON.stringify(args.framePath))
      throw new Error('Containing frame moved.');
    const child = window.frames[args.childIndex];
    const host = [...document.querySelectorAll('iframe,frame')].find(
      (element) => element.contentWindow === child,
    );
    if (!child || !host || !visible(host) || disabled(host))
      throw new Error('Containing iframe is unavailable or disabled.');
    for (let ancestor = host; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      if (style.rotate && !['none', '0deg'].includes(style.rotate))
        throw new Error('Rotated iframe clicks are not supported.');
      if (style.perspective && style.perspective !== 'none')
        throw new Error('Perspective iframe clicks are not supported.');
      if (
        style.scale &&
        style.scale !== 'none' &&
        style.scale.split(/\s+/).some((value) => Number(value) <= 0)
      )
        throw new Error('Reflected iframe clicks are not supported.');
      if (style.transform && style.transform !== 'none') {
        const matrix = new DOMMatrixReadOnly(style.transform);
        if (!matrix.is2D || matrix.b !== 0 || matrix.c !== 0 || matrix.a <= 0 || matrix.d <= 0)
          throw new Error('Rotated, skewed, or reflected iframe clicks are not supported.');
      }
    }
    const rect = host.getBoundingClientRect(),
      style = getComputedStyle(host);
    if (!host.offsetWidth || !host.offsetHeight || !args.viewportWidth || !args.viewportHeight)
      throw new Error('Containing iframe has no usable viewport.');
    const sx = rect.width / host.offsetWidth,
      sy = rect.height / host.offsetHeight;
    const edge = (name) => parseFloat(style[name]) || 0;
    const left = (edge('borderLeftWidth') + edge('paddingLeft')) * sx;
    const right = (edge('borderRightWidth') + edge('paddingRight')) * sx;
    const top = (edge('borderTopWidth') + edge('paddingTop')) * sy;
    const bottom = (edge('borderBottomWidth') + edge('paddingBottom')) * sy;
    const x = rect.left + left + (args.x * (rect.width - left - right)) / args.viewportWidth;
    const y = rect.top + top + (args.y * (rect.height - top - bottom)) / args.viewportHeight;
    if (
      x < 0 ||
      x >= innerWidth ||
      y < 0 ||
      y >= innerHeight ||
      document.elementFromPoint(x, y) !== host
    )
      throw new Error('Containing iframe is outside the viewport or covered by another element.');
    return { x, y, ...context };
  }
  function clickPoint(element) {
    for (const rect of element.getClientRects()) {
      const left = Math.max(0, rect.left),
        top = Math.max(0, rect.top),
        right = Math.min(innerWidth, rect.right),
        bottom = Math.min(innerHeight, rect.bottom);
      if (right <= left || bottom <= top) continue;
      const x = (left + right) / 2,
        y = (top + bottom) / 2,
        hit = document.elementFromPoint(x, y);
      if (hit && (hit === element || element.contains(hit))) return { x, y };
    }
    throw new Error('Click target is outside the viewport or covered by another element.');
  }
  function uniqueSelector(selector) {
    try {
      return document.querySelectorAll(selector).length === 1;
    } catch {
      return false;
    }
  }
  function selectorFor(element) {
    const parts = [];
    for (let current = element; current && parts.length < 16; current = current.parentElement) {
      for (const attribute of ['id', 'data-testid', 'aria-label']) {
        const value = current.getAttribute(attribute);
        if (!value || /[\r\n]/.test(value)) continue;
        const prefix = `[${attribute}=${JSON.stringify(value)}]`;
        const selector = [prefix, ...parts].join(' > ');
        if (uniqueSelector(prefix) && uniqueSelector(selector)) return selector;
      }
      const siblings = [...(current.parentElement?.children || [current])].filter(
        (sibling) => sibling.localName === current.localName,
      );
      parts.unshift(`${current.localName}:nth-of-type(${siblings.indexOf(current) + 1})`);
      const selector = parts.join(' > ');
      if (uniqueSelector(selector)) return selector;
    }
  }
  function validateClick(args) {
    if (args.commandID && cancelledActions.has(args.commandID))
      throw new Error('Browser action cancelled before execution.');
    if (!enabled) throw new Error('Browser access is disabled.');
    const element = refs.get(args.ref);
    if (
      args.documentID !== documentID ||
      args.snapshotRevision !== snapshotRevision ||
      args.controlRevision !== controlRevision ||
      snapshotURL !== location.href ||
      !element?.isConnected ||
      !visible(element) ||
      disabled(element)
    )
      throw new Error('Click target changed or became disabled. Call read_page again.');
    // Layout can shift without making the prepared point unsafe. Validate the
    // actual dispatch point, not equality with a newly computed center.
    if (
      !Array.from(element.getClientRects()).some(
        (rect) =>
          args.x >= Math.max(0, rect.left) &&
          args.x < Math.min(innerWidth, rect.right) &&
          args.y >= Math.max(0, rect.top) &&
          args.y < Math.min(innerHeight, rect.bottom),
      )
    )
      throw new Error('Click target moved. Call read_page again.');
    const hit = document.elementFromPoint(args.x, args.y);
    if (!hit || (hit !== element && !element.contains(hit)))
      throw new Error('Click target moved or is covered. Call read_page again.');
    if (args.framePath) {
      const context = frameContext();
      if (
        JSON.stringify(context.framePath) !== JSON.stringify(args.framePath) ||
        context.viewportWidth !== args.viewportWidth ||
        context.viewportHeight !== args.viewportHeight
      )
        throw new Error('Click frame moved or resized. Call read_page again.');
    }
    return { valid: true };
  }
  function run(tool, args = {}) {
    if (typeof args.indicatorHidden === 'boolean') setIndicatorHidden(args.indicatorHidden);
    if (args.commandID && cancelledActions.has(args.commandID))
      throw new Error('Browser action cancelled before execution.');
    if (!enabled) throw new Error('Browser access is disabled.');
    if (tool === 'keyboard_guard') {
      const observed = focusObservation;
      if (
        !document.hasFocus() ||
        args.documentID !== documentID ||
        snapshotURL !== location.href ||
        !observed ||
        observed.token !== args.focusToken ||
        observed.revision !== focusRevision ||
        observed.element !== focusedElement() ||
        !observed.element.isConnected ||
        disabled(observed.element) ||
        editorState(observed.element).some(
          (value, index) => value !== observed.editorState[index],
        ) ||
        typeof args.commandID !== 'string' ||
        (observed.claimedBy && (args.consume || observed.claimedBy !== args.commandID))
      )
        throw new Error('Keyboard focus changed or the token expired. Call read_page again.');
      if (args.requireEditable && !editable(observed.element))
        throw new Error('Focus an editable control before insert_text, then read_page again.');
      if (args.consume) observed.claimedBy = args.commandID;
      activity('Keyboard input');
      return { valid: true };
    }
    if (tool === 'resolve_target') {
      const matches = document.querySelectorAll(args.selector);
      if (matches.length !== 1 || !visible(matches[0]))
        throw new Error('Recorded selector must match exactly one visible element.');
      const element = matches[0];
      if (args.rejectPassword && element.type === 'password')
        throw new Error('Password fields cannot be included in a replayable recording.');
      snapshotRevision++;
      snapshotURL = location.href;
      refs = new Map();
      const ref = `e${++refCounter}`;
      refs.set(ref, element);
      return { ref, documentID };
    }
    if (tool === 'inspect_conditions') {
      return {
        passed: args.checks.every((check) => {
          if (check.url && location.href !== new URL(check.url).href) return false;
          if (!check.selector) return !!check.url;
          const elements = document.querySelectorAll(check.selector);
          if (!elements.length)
            return (
              check.visible === false &&
              check.text === undefined &&
              check.value === undefined &&
              check.checked === undefined
            );
          if (elements.length !== 1) return false;
          const element = elements[0];
          if (check.visible !== undefined && visible(element) !== check.visible) return false;
          if (
            check.text !== undefined &&
            (element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim() !==
              check.text
          )
            return false;
          if (
            check.value !== undefined &&
            (element.type === 'password' || element.value !== check.value)
          )
            return false;
          if (check.checked !== undefined && element.checked !== check.checked) return false;
          return true;
        }),
      };
    }
    if (tool === 'read_page') {
      activity('Reading page');
      refs = new Map();
      snapshotRevision++;
      snapshotURL = location.href;
      const elements = [];
      const candidates = [...document.querySelectorAll(interactiveSelector)].filter(
        (el) =>
          (visible(el) || el.matches('input[type="file"]')) &&
          (!el.matches('label') ||
            el.control?.matches('input[type="checkbox"],input[type="radio"]')),
      );
      // Portalled popup options often follow hundreds of table controls in DOM order.
      // Keep open menus/listboxes/dialogs ahead of background controls at the ref cap.
      candidates.sort(
        (a, b) => Number(!a.closest(popupSelector)) - Number(!b.closest(popupSelector)),
      );
      for (const el of candidates.slice(0, 300)) {
        const ref = `e${++refCounter}`;
        refs.set(ref, el);
        const entry = {
          ref,
          tag: el.tagName.toLowerCase(),
          type: el.getAttribute('role') || el.type || null,
          label: label(el),
          disabled: disabled(el),
        };
        entry.selector = selectorFor(el);
        if (el.matches('input[type="file"]')) {
          entry.accept = el.accept;
          entry.multiple = el.multiple;
          entry.hidden = !visible(el);
        }
        if (el.matches('input,textarea,select') && el.type !== 'password')
          entry.value = el.value?.slice(0, 2000);
        if (el.matches('select'))
          entry.options = [...el.options]
            .slice(0, 100)
            .map((o) => ({ value: o.value, text: o.text }));
        if (el.matches('input[type="checkbox"],input[type="radio"]')) entry.checked = el.checked;
        const checked = el.getAttribute('aria-checked');
        if (checked === 'true' || checked === 'false') entry.checked = checked === 'true';
        else if (checked === 'mixed') entry.checked = 'mixed';
        const selected = el.getAttribute('aria-selected');
        if (selected === 'true' || selected === 'false') entry.ariaSelected = selected === 'true';
        const expanded = el.getAttribute('aria-expanded');
        if (expanded === 'true' || expanded === 'false') entry.expanded = expanded === 'true';
        if (el.matches('a')) entry.href = el.href;
        elements.push(entry);
      }
      return {
        documentID,
        title: document.title,
        url: location.href,
        text: (document.body?.innerText || '').slice(0, 40000),
        elements,
        totalElements: candidates.length,
        elementsTruncated: candidates.length > elements.length,
        focus: focusSnapshot(),
        ...frameContext(),
      };
    }
    if (tool === 'scroll') {
      if (args.documentID && args.documentID !== documentID)
        throw new Error('Frame changed. Call read_page again.');
      activity('Scrolling');
      cursor.style.opacity = '1';
      cursorShown = true;
      moveCursor(innerWidth / 2, args.deltaY >= 0 ? innerHeight * 0.75 : innerHeight * 0.25);
      window.scrollBy({ top: args.deltaY, behavior: 'instant' });
      return { scrollY: window.scrollY };
    }
    if (args.documentID !== documentID || snapshotURL !== location.href)
      throw new Error('Page changed. Call read_page again.');
    const el = refs.get(args.ref);
    const revision = snapshotRevision;
    if (tool === 'upload_files' || tool === 'paste') {
      if (!el?.isConnected || disabled(el))
        throw new Error('Upload/paste target expired or disabled. Call read_page again.');
      if (args.commandID && cancelledActions.has(args.commandID))
        throw new Error('Browser action cancelled before execution.');
      if (tool === 'upload_files' && !el.matches('input[type="file"]'))
        throw new Error('Use a file-input ref from read_page for upload_files.');
      if (tool === 'paste' && !visible(el)) throw new Error('Paste target must be visible.');
      if (tool === 'paste' && (el.readOnly || el.closest('[aria-readonly="true"]')))
        throw new Error('Paste target is read-only.');
      const files = args.files || [];
      if (!Array.isArray(files) || files.length > 10) throw new Error('Invalid file payload.');
      if (tool === 'upload_files' && (!files.length || (files.length > 1 && !el.multiple)))
        throw new Error('This file input does not accept the selected number of files.');
      if (tool === 'paste' && (typeof args.text === 'string') === files.length > 0)
        throw new Error('Paste requires exactly one of text or files.');
      const transfer = new DataTransfer();
      let total = 0;
      for (const file of files) {
        if (
          typeof file.name !== 'string' ||
          typeof file.type !== 'string' ||
          typeof file.data !== 'string'
        )
          throw new Error('Invalid file payload.');
        const bytes = Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
        total += bytes.length;
        if (total > 10 * 1024 * 1024) throw new Error('Selected files exceed 10 MiB.');
        if (tool === 'upload_files' && el.accept) {
          const accepted = el.accept
            .split(',')
            .map((value) => value.trim().toLowerCase())
            .filter(Boolean);
          if (
            accepted.length &&
            !accepted.some((value) =>
              value.startsWith('.')
                ? file.name.toLowerCase().endsWith(value)
                : value.endsWith('/*')
                  ? file.type.toLowerCase().startsWith(value.slice(0, -1))
                  : value === file.type.toLowerCase(),
            )
          )
            throw new Error('A selected file does not match this input’s accepted file types.');
        }
        transfer.items.add(new File([bytes], file.name, { type: file.type }));
      }
      if (tool === 'upload_files') {
        el.files = transfer.files;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        if (typeof args.text === 'string') transfer.setData('text/plain', args.text);
        el.focus();
        const unhandled = el.dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData: transfer,
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        );
        // Synthetic paste has no browser default insertion. Supply it for ordinary
        // text editors only when the site's handler did not consume the event.
        if (
          unhandled &&
          typeof args.text === 'string' &&
          editable(el) &&
          el.isConnected &&
          enabled
        ) {
          if (el.matches('input,textarea')) {
            const start = el.selectionStart ?? el.value.length;
            const end = el.selectionEnd ?? start;
            const value = el.value.slice(0, start) + args.text + el.value.slice(end);
            const prototype = el.matches('textarea')
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(prototype, 'value').set.call(el, value);
            if (el.selectionStart !== null)
              el.setSelectionRange(start + args.text.length, start + args.text.length);
            el.dispatchEvent(
              new InputEvent('input', {
                bubbles: true,
                inputType: 'insertFromPaste',
                data: args.text,
              }),
            );
          } else if (focusedElement() === el) document.execCommand('insertText', false, args.text);
        }
      }
      return {
        dispatched: true,
        files: files.map((file) => ({ name: file.name, type: file.type })),
        verify: 'Inspect the page to confirm acceptance; no automatic retry.',
      };
    }
    if (!el || !el.isConnected || !visible(el))
      throw new Error('Element ref expired. Call read_page again.');
    if (disabled(el)) throw new Error('Element is disabled');
    el.scrollIntoView({ block: 'center' });
    return (async () => {
      await pointAt(
        el,
        { click: 'Clicking', type: 'Typing', select: 'Selecting', check: 'Checking' }[tool] ||
          'Working',
        args.commandID,
      );
      if (
        revision !== snapshotRevision ||
        !el.isConnected ||
        snapshotURL !== location.href ||
        !visible(el) ||
        disabled(el)
      )
        throw new Error('Page changed before the action. Call read_page again.');
      if (tool === 'click') {
        const target = {
          ...clickPoint(el),
          documentID,
          snapshotRevision,
          controlRevision,
          ...(window !== window.top ? frameContext() : {}),
        };
        validateClick({ ...args, ...target });
        return { clickTarget: target };
      } else if (tool === 'type') {
        if (el.matches('input,textarea')) {
          if (
            el.readOnly ||
            (el.tagName === 'INPUT' &&
              ['checkbox', 'radio', 'file', 'submit', 'button', 'hidden'].includes(el.type))
          )
            throw new Error('Element is not a text input');
          el.focus();
          const prototype =
            el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(prototype, 'value').set.call(el, args.text);
        } else if (el.isContentEditable) {
          el.focus();
          el.textContent = args.text;
        } else throw new Error('Element is not editable');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (tool === 'select') {
        if (
          !el.matches('select') ||
          ![...el.options].some((o) => o.value === args.value && !o.disabled)
        )
          throw new Error('Dropdown option not found');
        el.value = args.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (tool === 'check') {
        if (!el.matches('input[type="checkbox"],input[type="radio"]'))
          throw new Error('Element is not a checkbox or radio');
        if (el.checked !== args.checked) el.click();
        if (el.checked !== args.checked)
          throw new Error('Page did not accept the requested checked state');
      } else throw new Error('Unknown browser action');
      return { ok: true, url: location.href };
    })();
  }
  const onMessage = (message, sender, respond) => {
    if (sender.id !== globalThis.chrome?.runtime?.id) return;
    if (message.type === 'opencode-disable') setEnabled(false);
    else if (message.type === 'opencode-cancel' && typeof message.id === 'string') {
      cancelledActions.add(message.id);
      if (cancelledActions.size > 100)
        cancelledActions.delete(cancelledActions.values().next().value);
    } else return;
    respond?.({ ok: true });
  };
  globalThis.chrome?.runtime?.onMessage?.addListener(onMessage);
  globalThis.__opencodeChrome = {
    version: 11,
    runtimeRevision: globalThis.__opencodeChromeRevision,
    run,
    validateClick,
    frameContext,
    projectFramePoint,
    setEnabled,
    setIndicatorHidden,
    dispose: () => {
      setEnabled(false);
      document.removeEventListener('focusin', changedFocus, true);
      document.removeEventListener('focusout', changedFocus, true);
      window.removeEventListener('blur', changedFocus);
      globalThis.chrome?.runtime?.onMessage?.removeListener(onMessage);
    },
  };
})();
