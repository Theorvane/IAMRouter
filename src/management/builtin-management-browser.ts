import { THEMES } from '@theorvane/design-system/themes';
import { validateBuiltinManagementSsoOrigin } from '../gateway/builtin-management-sso-config.ts';
import { PROVIDER_CATALOG } from '../providers/provider-catalog.ts';
import { BRAND_ICON_LINKS, BRAND_ICONS } from './brand-icons.ts';
import { managementStylesheet } from './builtin-management-css.ts';
import { mountManagementDashboard } from './builtin-management-dashboard.ts';
import { DICTIONARIES, LOCALE_STORAGE_KEY } from './i18n/index.ts';
import { mountModelRouterPanel } from './model-router-panel.ts';
import {
  createPlaygroundSession,
  mountPlaygroundPanel,
  parsePlaygroundMarkdown,
} from './playground-panel.ts';
import { themePrepaintScript } from './theme/assets.ts';
import { THEME_STORAGE_KEY } from './theme/index.ts';

/** Serialized typed source; the runtime strips erasable types, so this is plain JavaScript. */
const dashboardSource = mountManagementDashboard.toString();
const i18nBundleJson = JSON.stringify(DICTIONARIES)
  .replace(/</gu, '\\u003c')
  .replace(/>/gu, '\\u003e')
  .replace(/\u2028/gu, '\\u2028')
  .replace(/\u2029/gu, '\\u2029');

const script = `(function () {
  const svgNs = 'http://www.w3.org/2000/svg';
  const I18N_DICTS = ${i18nBundleJson};
  const LOCALE_KEY = ${JSON.stringify(LOCALE_STORAGE_KEY)};
  const THEME_KEY = ${JSON.stringify(THEME_STORAGE_KEY)};
  const PALETTES = ${JSON.stringify(THEMES)};
  let palette = safeStorageGet('iamrouter.palette');
  if (!PALETTES.some(function (p) { return p.id === palette; })) palette = 'theorvane';
  const mountManagementDashboard = ${dashboardSource};
  const mountModelRouterPanel = ${mountModelRouterPanel.toString()};
  const createPlaygroundSession = ${createPlaygroundSession.toString()};
  const parsePlaygroundMarkdown = ${parsePlaygroundMarkdown.toString()};
  const mountPlaygroundPanel = ${mountPlaygroundPanel.toString()};

  function normalizeLocale(val) {
    if (typeof val !== 'string') return undefined;
    const cleaned = val.trim().toLowerCase().replace(/_/g, '-');
    if (cleaned === 'ko' || cleaned.startsWith('ko-')) return 'ko';
    if (cleaned === 'en' || cleaned.startsWith('en-')) return 'en';
    return undefined;
  }

  function safeStorageGet(key) {
    try {
      return typeof localStorage !== 'undefined' && localStorage ? localStorage.getItem(key) : null;
    } catch {
      return null;
    }
  }

  function safeStorageSet(key, value) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) localStorage.setItem(key, value);
    } catch {}
  }

  function detectInitialLocale() {
    const stored = normalizeLocale(safeStorageGet(LOCALE_KEY));
    if (stored) return stored;
    if (typeof navigator !== 'undefined' && navigator) {
      if (Array.isArray(navigator.languages)) {
        for (const candidate of navigator.languages) {
          const hit = normalizeLocale(candidate);
          if (hit) return hit;
        }
      }
      const single = normalizeLocale(navigator.language);
      if (single) return single;
    }
    return 'en';
  }

  function interpolateText(template, vars) {
    if (!vars) return template;
    return template.replace(/\\{\\{(\\w+)\\}\\}/g, function (match, key) {
      return Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match;
    });
  }

  let currentLocale = detectInitialLocale();
  const localeListeners = new Set();

  function syncDocLang() {
    try {
      if (document && document.documentElement) document.documentElement.lang = currentLocale;
    } catch {}
  }
  syncDocLang();

  const i18n = {
    getLocale: function () { return currentLocale; },
    setLocale: function (next) {
      const normalized = normalizeLocale(next) || 'en';
      currentLocale = normalized;
      safeStorageSet(LOCALE_KEY, normalized);
      syncDocLang();
      for (const listener of localeListeners) listener(normalized);
    },
    t: function (key, fallback, vars) {
      const dict = I18N_DICTS[currentLocale] || I18N_DICTS.en;
      const base = Object.prototype.hasOwnProperty.call(dict, key)
        ? dict[key]
        : Object.prototype.hasOwnProperty.call(I18N_DICTS.en, key)
          ? I18N_DICTS.en[key]
          : fallback;
      return interpolateText(base, vars);
    },
    translateErrorCode: function (code) {
      if (!code) return undefined;
      const key = 'error.code.' + code;
      const dict = I18N_DICTS[currentLocale] || I18N_DICTS.en;
      return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
    },
    subscribe: function (listener) {
      localeListeners.add(listener);
      return function () { localeListeners.delete(listener); };
    },
  };

  function normalizeThemePref(val) {
    if (typeof val !== 'string') return undefined;
    const cleaned = val.trim().toLowerCase();
    return cleaned === 'system' || cleaned === 'light' || cleaned === 'dark' ? cleaned : undefined;
  }

  let themeMedia = null;
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      themeMedia = window.matchMedia('(prefers-color-scheme: dark)');
    }
  } catch {}
  let prefersDark = Boolean(themeMedia && themeMedia.matches);
  let themePreference = normalizeThemePref(safeStorageGet(THEME_KEY)) || 'system';
  let resolvedTheme = themePreference === 'system' ? (prefersDark ? 'dark' : 'light') : themePreference;
  const themeListeners = new Set();

  function syncDocTheme() {
    try {
      const el = document && document.documentElement;
      if (!el) return;
      if (typeof el.setAttribute === 'function') {
        el.setAttribute('data-theme', resolvedTheme);
        el.setAttribute('data-theme-mode', resolvedTheme);
        el.setAttribute('data-palette', palette);
        el.setAttribute('data-theme-preference', themePreference);
      }
      if (el.classList && typeof el.classList.toggle === 'function') {
        el.classList.toggle('dark', resolvedTheme === 'dark');
      }
    } catch {}
  }
  syncDocTheme();

  if (themeMedia && typeof themeMedia.addEventListener === 'function') {
    themeMedia.addEventListener('change', function (ev) {
      prefersDark = Boolean(ev && ev.matches);
      const nextResolved = themePreference === 'system' ? (prefersDark ? 'dark' : 'light') : themePreference;
      if (nextResolved !== resolvedTheme) {
        resolvedTheme = nextResolved;
        syncDocTheme();
        for (const listener of themeListeners) {
          listener({ preference: themePreference, resolved: resolvedTheme });
        }
      }
    });
  }

  const theme = {
    getPalette: function () { return palette; },
    getPalettes: function () { return PALETTES; },
    setPalette: function (next) {
      palette = PALETTES.some(function (p) { return p.id === next; }) ? next : 'theorvane';
      safeStorageSet('iamrouter.palette', palette);
      syncDocTheme();
      for (const listener of themeListeners) listener({ preference: themePreference, resolved: resolvedTheme });
    },
    getPreference: function () { return themePreference; },
    getResolved: function () { return resolvedTheme; },
    setPreference: function (next) {
      const normalized = normalizeThemePref(next) || 'system';
      themePreference = normalized;
      resolvedTheme = normalized === 'system' ? (prefersDark ? 'dark' : 'light') : normalized;
      safeStorageSet(THEME_KEY, normalized);
      syncDocTheme();
      for (const listener of themeListeners) {
        listener({ preference: themePreference, resolved: resolvedTheme });
      }
    },
    subscribe: function (listener) {
      themeListeners.add(listener);
      return function () { themeListeners.delete(listener); };
    },
  };

  const paletteSelect = document.getElementById('appearance-palette');
  const modeSelect = document.getElementById('appearance-mode');
  if (paletteSelect) {
    for (const p of PALETTES) {
      const option = document.createElement('option');
      option.value = p.id;
      option.textContent = p.label;
      paletteSelect.appendChild(option);
    }
    paletteSelect.value = palette;
    paletteSelect.addEventListener('change', function () { theme.setPalette(paletteSelect.value); });
  }
  if (modeSelect) {
    modeSelect.value = themePreference;
    modeSelect.addEventListener('change', function () { theme.setPreference(modeSelect.value); });
  }

  function tr(key, fallback, vars) {
    return i18n.t(key, fallback, vars);
  }
  const tabsContainer = document.getElementById('auth-tabs');
  const tabStandard = document.getElementById('tab-standard');
  const tabSso = document.getElementById('tab-sso');
  const tabSsoLabel = document.getElementById('tab-sso-label');
  const panelStandard = document.getElementById('panel-standard');
  const panelSso = document.getElementById('panel-sso');
  const loginLangKo = document.getElementById('login-lang-ko');
  const loginLangEn = document.getElementById('login-lang-en');
  const loginLangSwitch = document.getElementById('login-lang-switch');
  const loginTitleLine1 = document.getElementById('login-title-line1');
  const loginTitleLine2 = document.getElementById('login-title-line2');
  const loginDescription = document.getElementById('login-description');

  const standardLoginForm = document.getElementById('standard-login-form');
  const standardStatusBadge = document.getElementById('standard-status-badge');
  const accountLabel = document.getElementById('account-label');
  const accountInput = document.getElementById('account-input');
  const passwordLabel = document.getElementById('password-label');
  const passwordInput = document.getElementById('password-input');
  const pwToggle = document.getElementById('pw-toggle');
  const standardStatus = document.getElementById('standard-status');
  const signinBtn = document.getElementById('signin-btn');

  const bootstrapBanner = document.getElementById('bootstrap-banner');
  const bootstrapBannerTitle = document.getElementById('bootstrap-banner-title');
  const bootstrapBannerSub = document.getElementById('bootstrap-banner-sub');
  const openSignupBtn = document.getElementById('open-signup-btn');
  const bootstrapSignupForm = document.getElementById('bootstrap-signup-form');
  const signupSecureBadgeText = document.getElementById('signup-secure-badge-text');
  const signupOneTimeBadgeText = document.getElementById('signup-onetime-badge-text');
  const signupAccountLabel = document.getElementById('signup-account-label');
  const signupAccountHint = document.getElementById('signup-account-hint');
  const signupAccountInput = document.getElementById('signup-account-input');
  const signupPasswordLabel = document.getElementById('signup-password-label');
  const signupPasswordInput = document.getElementById('signup-password-input');
  const signupPwToggle = document.getElementById('signup-pw-toggle');
  const signupConfirmLabel = document.getElementById('signup-confirm-label');
  const signupConfirmInput = document.getElementById('signup-confirm-input');
  const signupTokenLabel = document.getElementById('signup-token-label');
  const signupTokenInput = document.getElementById('signup-token-input');
  const signupTokenToggle = document.getElementById('signup-token-toggle');
  const signupStatus = document.getElementById('signup-status');
  const signupSubmitBtn = document.getElementById('signup-submit-btn');
  const signupBackBtn = document.getElementById('signup-back-btn');

  const ssoTabDot = document.getElementById('sso-tab-dot');
  const ssoStatusBadge = document.getElementById('sso-status-badge');
  const ssoProviderTitle = document.getElementById('sso-provider-title');
  const ssoProviderSub = document.getElementById('sso-provider-sub');
  const ssoGuidance = document.getElementById('sso-guidance');
  const ssoStateLabel = document.getElementById('sso-state-label');
  const ssoCsrfInput = document.getElementById('sso-csrf-input');
  const ssoContinueBtn = document.getElementById('sso-continue-btn');

  const helpLine1 = document.getElementById('help-line-1');
  const loginStage = document.getElementById('login-stage');
  const loginView = document.getElementById('login-view');
  const sessionView = document.getElementById('session-view');
  const sessionStatus = document.getElementById('session-status');
  const dashboardRoot = document.getElementById('dashboard-root');
  let signingOut = false;
  let sessionActiveState = false;
  let lastMethodsPayload = { standard: { enabled: true }, sso: { enabled: false } };
  let standardNoticeState = null;
  let signupNoticeState = null;
  let sessionNoticeState = null;

  let csrf = '';
  let standardAvailable = true;
  let ssoAvailable = false;
  let signupAvailable = false;
  let signupViewOpen = false;
  const accountPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
  const utf8Encoder = new TextEncoder();

  async function api(path, body) {
    return fetch(path, {
      method: body ? 'POST' : 'GET',
      mode:'same-origin',
      credentials:'same-origin',
      cache:'no-store',
      headers:{
        'x-iamrouter-management':'1',
        accept:'application/json',
        ...(body?{'content-type':'application/json'}:{}),
      },
      ...(body?{body:JSON.stringify(body)}:{}),
    });
  }

  function createSvg(width, height, stroke, strokeWidth, children) {
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', stroke);
    svg.setAttribute('stroke-width', String(strokeWidth));
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const child of children) {
      const node = document.createElementNS(svgNs, child.tag);
      for (const [k, v] of Object.entries(child.attrs)) node.setAttribute(k, v);
      svg.appendChild(node);
    }
    return svg;
  }

  function createCheckIcon() {
    return createSvg(10, 10, '#3b8251', 2, [{ tag: 'polyline', attrs: { points: '20 6 9 17 4 12' } }]);
  }

  function createErrorIcon() {
    return createSvg(11, 11, '#b44444', 2, [
      { tag: 'line', attrs: { x1: '18', y1: '6', x2: '6', y2: '18' } },
      { tag: 'line', attrs: { x1: '6', y1: '6', x2: '18', y2: '18' } },
    ]);
  }

  function renderErrorInto(container, key, fallback) {
    const message = tr(key, fallback);
    if (container === standardStatus) standardNoticeState = { kind: 'error', key: key, fallback: fallback };
    else if (container === signupStatus) signupNoticeState = { kind: 'error', key: key, fallback: fallback };
    else if (container === sessionStatus) sessionNoticeState = { kind: 'error', key: key, fallback: fallback };
    container.classList.remove('is-empty', 'is-hidden');
    const badge = document.createElement('span');
    badge.className = 'badge badge-error';
    badge.appendChild(createErrorIcon());
    badge.appendChild(document.createTextNode(' ' + tr('login.badgeError', 'Error')));
    const msg = document.createElement('span');
    msg.className = 'status-msg';
    msg.textContent = message;
    container.replaceChildren(badge, msg);
  }

  function renderSuccessInto(container, key, fallback) {
    const message = tr(key, fallback);
    if (container === standardStatus) standardNoticeState = { kind: 'success', key: key, fallback: fallback };
    else if (container === signupStatus) signupNoticeState = { kind: 'success', key: key, fallback: fallback };
    else if (container === sessionStatus) sessionNoticeState = { kind: 'success', key: key, fallback: fallback };
    container.classList.remove('is-empty', 'is-hidden');
    const badge = document.createElement('span');
    badge.className = 'badge badge-pass';
    badge.appendChild(createCheckIcon());
    badge.appendChild(document.createTextNode(' ' + tr('login.badgeReady', 'Ready')));
    const msg = document.createElement('span');
    msg.className = 'status-msg is-success';
    msg.textContent = message;
    container.replaceChildren(badge, msg);
  }

  function clearStandardStatus() {
    standardNoticeState = null;
    standardStatus.classList.add('is-empty');
    standardStatus.replaceChildren();
  }

  function clearSignupStatus() {
    signupNoticeState = null;
    signupStatus.classList.add('is-empty');
    signupStatus.replaceChildren();
  }

  function clearSessionStatus() {
    sessionNoticeState = null;
    sessionStatus.classList.add('is-hidden');
    sessionStatus.replaceChildren();
  }

  function resetPasswordVisibility() {
    passwordInput.type = 'password';
    pwToggle.setAttribute('aria-pressed', 'false');
    pwToggle.setAttribute('aria-label', tr('login.showPassword', 'Show password'));
  }

  function resetSignupSecretFields() {
    signupPasswordInput.value = '';
    signupConfirmInput.value = '';
    signupTokenInput.value = '';
    signupPasswordInput.type = 'password';
    signupPwToggle.setAttribute('aria-pressed', 'false');
    signupPwToggle.setAttribute('aria-label', tr('login.showPassword', 'Show password'));
    signupTokenInput.type = 'password';
    signupTokenToggle.setAttribute('aria-pressed', 'false');
    signupTokenToggle.setAttribute('aria-label', tr('login.showSetupToken', 'Show setup token'));
  }

  function syncSignupVisibility() {
    if (!signupAvailable) {
      signupViewOpen = false;
      resetSignupSecretFields();
      clearSignupStatus();
      bootstrapBanner.classList.add('is-hidden');
      bootstrapSignupForm.classList.add('is-hidden');
      standardLoginForm.classList.remove('is-hidden');
      return;
    }
    bootstrapBanner.classList.toggle('is-hidden', signupViewOpen);
    bootstrapSignupForm.classList.toggle('is-hidden', !signupViewOpen);
    standardLoginForm.classList.toggle('is-hidden', signupViewOpen);
  }

  function openSignupView() {
    if (!signupAvailable) return;
    signupViewOpen = true;
    clearStandardStatus();
    clearSignupStatus();
    passwordInput.value = '';
    resetPasswordVisibility();
    syncSignupVisibility();
    signupAccountInput.focus();
  }

  function closeSignupView() {
    signupViewOpen = false;
    resetSignupSecretFields();
    clearSignupStatus();
    syncSignupVisibility();
  }

  function setActiveTab(tab) {
    const isStandard = tab === 'standard';
    tabsContainer.setAttribute('data-active', isStandard ? 'standard' : 'sso');
    tabStandard.setAttribute('aria-selected', String(isStandard));
    tabSso.setAttribute('aria-selected', String(!isStandard));
    panelStandard.classList.toggle('is-hidden', !isStandard);
    panelSso.classList.toggle('is-hidden', isStandard);
  }

  function applyMethods(methods) {
    lastMethodsPayload = methods || { standard: { enabled: true }, sso: { enabled: false } };
    standardAvailable = Boolean(methods && methods.standard && methods.standard.enabled);
    ssoAvailable = Boolean(methods && methods.sso && methods.sso.enabled);

    if (standardAvailable) {
      standardStatusBadge.className = 'badge badge-pass';
      standardStatusBadge.replaceChildren(
        createCheckIcon(),
        document.createTextNode(' ' + tr('login.badgeEnabled', 'Enabled')),
      );
      signinBtn.disabled = false;
      signinBtn.setAttribute('aria-disabled', 'false');
    } else {
      standardStatusBadge.className = 'badge badge-muted';
      standardStatusBadge.textContent = tr('login.badgeDisabled', 'Disabled');
      signinBtn.disabled = true;
      signinBtn.setAttribute('aria-disabled', 'true');
    }

    if (ssoAvailable) {
      const label =
        methods && methods.sso && typeof methods.sso.label === 'string' && methods.sso.label
          ? methods.sso.label
          : tr('login.ssoDefaultProvider', 'OIDC Identity Provider');
      ssoTabDot.classList.add('is-ready');
      ssoStatusBadge.className = 'badge badge-pass';
      ssoStatusBadge.replaceChildren(
        createCheckIcon(),
        document.createTextNode(' ' + tr('login.badgeConfigured', 'Configured')),
      );
      ssoProviderTitle.textContent = label;
      ssoProviderSub.textContent = tr('login.ssoStatusReady', 'Status: Ready');
      ssoGuidance.textContent = tr(
        'login.ssoGuidanceReady',
        'Federated operator sign-in is ready. Continue to authenticate with your configured identity provider within the 120-second login window.',
      );
      ssoStateLabel.textContent = tr('login.ssoStateReady', 'STATE: READY');
      ssoContinueBtn.disabled = false;
      ssoContinueBtn.setAttribute('aria-disabled', 'false');
      ssoContinueBtn.textContent = tr('login.ssoContinue', 'Continue with SSO');
    } else {
      ssoTabDot.classList.remove('is-ready');
      ssoStatusBadge.className = 'badge badge-muted';
      ssoStatusBadge.textContent = tr('login.badgeNotConfigured', 'Not configured');
      ssoProviderTitle.textContent = tr('login.ssoExternalProvider', 'External Identity Provider');
      ssoProviderSub.textContent = tr('login.ssoStatusUnconfigured', 'Status: Unconfigured');
      ssoGuidance.textContent = tr(
        'login.ssoGuidanceUnconfigured',
        'SSO is not configured on this instance. Contact your operator or sign in with Standard Authentication.',
      );
      ssoStateLabel.textContent = tr('login.ssoStateDisabled', 'State: Disabled');
      ssoCsrfInput.value = '';
      ssoContinueBtn.disabled = true;
      ssoContinueBtn.setAttribute('aria-disabled', 'true');
      ssoContinueBtn.textContent = tr(
        'login.ssoContinueUnconfigured',
        'Continue with SSO (Not configured)',
      );
    }
  }

  function applyLoginLocale() {
    try {
      if (typeof document.title === 'string') {
        document.title = tr('login.pageTitle', 'IAMRouter — Management Console');
      }
    } catch {}
    const loc = i18n.getLocale();
    if (loginLangSwitch) loginLangSwitch.setAttribute('aria-label', tr('lang.switchAria', 'Select interface language'));
    if (loginLangKo) loginLangKo.setAttribute('aria-pressed', String(loc === 'ko'));
    if (loginLangEn) loginLangEn.setAttribute('aria-pressed', String(loc === 'en'));
    if (loginTitleLine1) loginTitleLine1.textContent = tr('login.titleLine1', 'Unified Built-in');
    if (loginTitleLine2) loginTitleLine2.textContent = tr('login.titleLine2', 'Management Login Screen');
    if (loginDescription) loginDescription.textContent = tr('login.description', 'Sign in to access the private LLM routing and IAM console. Authorized operators only.');
    if (tabsContainer) tabsContainer.setAttribute('aria-label', tr('login.tabsAria', 'Authentication method'));
    if (tabStandard) tabStandard.textContent = tr('login.tabStandard', 'Standard Authentication');
    if (tabSsoLabel) tabSsoLabel.textContent = tr('login.tabSso', 'SSO Authentication');
    if (accountLabel) accountLabel.textContent = tr('login.fieldAccount', 'Account');
    if (accountInput) accountInput.setAttribute('placeholder', tr('login.fieldAccountPlaceholder', 'Enter your operator account'));
    if (passwordLabel) passwordLabel.textContent = tr('login.fieldPassword', 'Password');
    if (passwordInput) passwordInput.setAttribute('placeholder', tr('login.fieldPasswordPlaceholder', 'Enter your password'));
    if (pwToggle) {
      pwToggle.setAttribute(
        'aria-label',
        passwordInput && passwordInput.type === 'text'
          ? tr('login.hidePassword', 'Hide password')
          : tr('login.showPassword', 'Show password'),
      );
    }
    if (signinBtn) signinBtn.textContent = tr('login.signIn', 'Sign in');
    if (bootstrapBannerTitle) bootstrapBannerTitle.textContent = tr('login.bootstrapTitle', 'No owner account enrolled');
    if (bootstrapBannerSub) bootstrapBannerSub.textContent = tr('login.bootstrapSub', '0-ACCOUNT WINDOW · ONE-TIME TOKEN REQUIRED');
    if (openSignupBtn) openSignupBtn.textContent = tr('login.bootstrapOpenBtn', 'Initial Owner Setup');
    if (signupSecureBadgeText) signupSecureBadgeText.textContent = tr('login.badgeInitialSetup', 'Initial Owner Setup');
    if (signupOneTimeBadgeText) signupOneTimeBadgeText.textContent = tr('login.badgeOneTime', 'One-Time');
    if (signupAccountLabel) signupAccountLabel.textContent = tr('login.fieldAccount', 'Account');
    if (signupAccountHint) signupAccountHint.textContent = tr('login.signupAccountHint', 'Lowercase a-z, 0-9, ., _, - (starts with letter or digit)');
    if (signupPasswordLabel) signupPasswordLabel.textContent = tr('login.fieldPassword', 'Password');
    if (signupPasswordInput) signupPasswordInput.setAttribute('placeholder', tr('login.signupPasswordPlaceholder', 'At least 12 UTF-8 bytes'));
    if (bootstrapSignupForm && typeof bootstrapSignupForm.querySelectorAll === 'function') {
      const hints = bootstrapSignupForm.querySelectorAll('.field-hint');
      if (hints && hints.length >= 2 && hints[1]) {
        hints[1].textContent = tr('login.signupPasswordHint', '12-1024 UTF-8 bytes');
      }
    }
    if (signupPwToggle) {
      signupPwToggle.setAttribute(
        'aria-label',
        signupPasswordInput && signupPasswordInput.type === 'text'
          ? tr('login.hidePassword', 'Hide password')
          : tr('login.showPassword', 'Show password'),
      );
    }
    if (signupConfirmLabel) signupConfirmLabel.textContent = tr('login.signupConfirmLabel', 'Confirm Password');
    if (signupConfirmInput) signupConfirmInput.setAttribute('placeholder', tr('login.signupConfirmPlaceholder', 'Re-enter your password'));
    if (signupTokenLabel) signupTokenLabel.textContent = tr('login.signupTokenLabel', 'One-Time Setup Token');
    if (signupTokenInput) signupTokenInput.setAttribute('placeholder', tr('login.signupTokenPlaceholder', 'Paste operator bootstrap token'));
    if (signupTokenToggle) {
      signupTokenToggle.setAttribute(
        'aria-label',
        signupTokenInput && signupTokenInput.type === 'text'
          ? tr('login.hideSetupToken', 'Hide setup token')
          : tr('login.showSetupToken', 'Show setup token'),
      );
    }
    if (signupSubmitBtn) signupSubmitBtn.textContent = tr('login.signupSubmit', 'Create owner account');
    if (signupBackBtn) signupBackBtn.textContent = tr('login.signupBack', 'Back to Sign in');
    if (helpLine1) helpLine1.textContent = tr('login.helpLine1', 'Operator-enrolled accounts only. Contact your administrator if you need access.');
    if (sessionView) sessionView.setAttribute('aria-label', tr('login.dashboardAria', 'Management dashboard'));
    applyMethods(lastMethodsPayload);
    if (standardNoticeState) {
      if (standardNoticeState.kind === 'error') {
        renderErrorInto(standardStatus, standardNoticeState.key, standardNoticeState.fallback);
      } else {
        renderSuccessInto(standardStatus, standardNoticeState.key, standardNoticeState.fallback);
      }
    }
    if (signupNoticeState) {
      if (signupNoticeState.kind === 'error') {
        renderErrorInto(signupStatus, signupNoticeState.key, signupNoticeState.fallback);
      } else {
        renderSuccessInto(signupStatus, signupNoticeState.key, signupNoticeState.fallback);
      }
    }
    if (sessionNoticeState) {
      if (sessionNoticeState.kind === 'error') {
        renderErrorInto(sessionStatus, sessionNoticeState.key, sessionNoticeState.fallback);
      } else {
        renderSuccessInto(sessionStatus, sessionNoticeState.key, sessionNoticeState.fallback);
      }
    }
  }

  if (loginLangKo) {
    loginLangKo.addEventListener('click', function () {
      i18n.setLocale('ko');
    });
  }
  if (loginLangEn) {
    loginLangEn.addEventListener('click', function () {
      i18n.setLocale('en');
    });
  }
  i18n.subscribe(applyLoginLocale);
  applyLoginLocale();

  function applyCapabilities(payload) {
    applyMethods(payload && payload.methods);
    signupAvailable = Boolean(payload && payload.signup && payload.signup.enabled);
    syncSignupVisibility();
  }

  async function loadCapabilities() {
    try {
      const res = await api('/management/auth/bootstrap');
      if (!res.ok) {
        ssoCsrfInput.value = '';
        applyCapabilities({
          methods: { standard: { enabled: true }, sso: { enabled: false } },
          signup: { enabled: false },
        });
        return;
      }
      const payload = await res.json();
      applyCapabilities(payload);
      ssoCsrfInput.value =
        ssoAvailable && typeof payload.csrf === 'string' ? payload.csrf : '';
    } catch {
      ssoCsrfInput.value = '';
      applyCapabilities({
        methods: { standard: { enabled: true }, sso: { enabled: false } },
        signup: { enabled: false },
      });
    }
  }

  function dashboardRequest(path, init) {
    const method = init && typeof init.method === 'string' ? init.method.toUpperCase() : 'GET';
    const isMutation = method === 'POST' || method === 'PUT' || method === 'DELETE';
    const hasBody = isMutation && init && init.body !== undefined;
    return fetch(path, {
      method,
      ...(init && init.signal ? {signal:init.signal} : {}),
      mode:'same-origin',
      credentials:'same-origin',
      cache:'no-store',
      headers:{
        'x-iamrouter-management':'1',
        accept:'application/json',
        ...(isMutation ? {'x-csrf-token':csrf} : {}),
        ...(hasBody ? {'content-type':'application/json'} : {}),
      },
      ...(hasBody ? {body:JSON.stringify(init.body)} : {}),
    });
  }

  function downloadText(filename, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 0);
  }

  const initialHashView =
    typeof window !== 'undefined' && window.location && typeof window.location.hash === 'string'
      ? window.location.hash.replace(/^#/, '')
      : '';

  let playgroundPrincipal = '';
  let playgroundSession = createPlaygroundSession();
  const dashboard = mountManagementDashboard({
    mountPlayground: function (root, options) {
      return mountPlaygroundPanel({ root: root, document: document,
        session: playgroundSession, parseMarkdown: parsePlaygroundMarkdown,
        canSend: options.canSend, enabled: options.enabled, navigate: options.navigate, canOpen: options.canOpen,
        t: function (key, vars) { return i18n.t(key, key, vars); },
        now: function () { return Date.now(); },
        storage: { get: safeStorageGet, set: safeStorageSet },
        request: dashboardRequest,
        copy: function (text) { return navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error()); },
        unauthorized: function () { playgroundSession.clear(); void refresh().catch(showUnavailable); } });
    },
    mountSelfService: function (root, mode, canWrite, options) {
      return mountModelRouterPanel({ root: root, heading: false, document: document, mode: mode, canWrite: canWrite, openRouting: options.openRouting,
        providerCatalog: ${JSON.stringify(PROVIDER_CATALOG.map(({ kind, name, protocol, authMechanism, apiBasePath }) => ({ kind, name, protocol, authMechanism, apiBasePath }))).replaceAll('<', '\\u003c')},
        locale: i18n.getLocale(), request: dashboardRequest,
        copy: function (text) { return navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error()); },
        unauthorized: function () { void refresh().catch(showUnavailable); } });
    },
    document: document,
    root: dashboardRoot,
    request: dashboardRequest,
    now: function () { return Date.now(); },
    unauthorized: function () {
      void refresh().catch(showUnavailable);
    },
    signOut: function () {
      void signOut();
    },
    onSessionRotated: function (nextCsrf) {
      if (typeof nextCsrf === 'string' && nextCsrf) csrf = nextCsrf;
    },
    download: downloadText,
    copy: function (text) {
      return navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error());
    },
    initialView: initialHashView,
    i18n: i18n,
    theme: theme,
    onNavigate: function (viewId) {
      if (
        typeof window !== 'undefined' &&
        window.history &&
        typeof window.history.replaceState === 'function'
      ) {
        const hash = viewId === 'history' ? '#analytics' : '#' + viewId;
        try {
          window.history.replaceState(null, '', hash);
        } catch {}
      }
    },
  });

  function showSignedOut() {
    csrf = '';
    sessionActiveState = false;
    dashboard.close();
    playgroundSession.clear();
    clearSessionStatus();
    sessionView.classList.add('is-hidden');
    loginStage.classList.remove('is-hidden');
    loginView.classList.remove('is-hidden');
  }

  function showUnavailable() {
    showSignedOut();
    renderErrorInto(standardStatus, 'login.errUnavailable', 'Management unavailable.');
  }

  async function refresh() {
    const result = await api('/management/auth/session');
    if (result.status === 401) {
      showSignedOut();
      await loadCapabilities();
      return;
    }
    if (!result.ok) throw new Error();
    const session = await result.json();
    if (playgroundPrincipal !== String(session.principalId)) {
      playgroundPrincipal = String(session.principalId);
      playgroundSession = createPlaygroundSession(playgroundPrincipal);
    }
    csrf = session.csrf;

    const meRes = await api('/management/v1/me');
    if (meRes.status === 401) {
      showSignedOut();
      await loadCapabilities();
      return;
    }
    if (!meRes.ok) throw new Error();
    const me = await meRes.json();
    const caps = session.capabilities && typeof session.capabilities === 'object' ? session.capabilities : {};
    const perms = session.permissions && typeof session.permissions === 'object' ? session.permissions : undefined;

    const jevMeta = session.jevChoice && typeof session.jevChoice === 'object' ? session.jevChoice : undefined;

    clearSessionStatus();
    sessionActiveState = true;
    loginStage.classList.add('is-hidden');
    loginView.classList.add('is-hidden');
    sessionView.classList.remove('is-hidden');
    dashboard.open({
      principalId: typeof me.principalId === 'string' ? me.principalId : String(session.principalId),
      authMethod: session.authMethod === 'sso' ? 'sso' : 'standard',
      capabilities: {
        usage: caps.usage === true,
        audit: caps.audit === true,
        routingConfiguration: caps.routingConfiguration === true,
        approvedRegistry: caps.approvedRegistry === true,
        tokenWrites: caps.tokenWrites === true,
        routingWrites: caps.routingWrites === true,
        providerAccounts: caps.providerAccounts === true,
        iam: caps.iam === true,
        iamWrites: caps.iamWrites === true,
        overview: caps.overview === true,
        accountSessions: caps.accountSessions === true,
        passwordChange: caps.passwordChange === true,
        routingDryRun: caps.routingDryRun === true,
        routingState: caps.routingState === true,
        routingTraces: caps.routingTraces === true,
        jevChoice: caps.jevChoice === true,
        jevConfigWrites: caps.jevConfigWrites === true,
        selfServiceModels: caps.selfServiceModels === true,
        livePlayground: caps.livePlayground === true,
      },
      ...(jevMeta && jevMeta.configured === true
        ? {
            jevChoice: {
              configured: true,
              ...(typeof jevMeta.origin === 'string' ? { origin: jevMeta.origin } : {}),
              ...(jevMeta.source === 'database' || jevMeta.source === 'environment'
                ? { source: jevMeta.source }
                : {}),
              ...(typeof jevMeta.model === 'string' ? { model: jevMeta.model } : {}),
            },
          }
        : {}),
      ...(perms
        ? {
            permissions: {
              isAdmin: perms.isAdmin === true,
              iamRead: perms.iamRead === true,
              iamWrite: perms.iamWrite === true,
              usageReadAll: perms.usageReadAll === true,
              usageReadSelf: perms.usageReadSelf === true,
              tokenManage: perms.tokenManage === true,
              tokenManageSelf: perms.tokenManageSelf === true,
              routingRead: perms.routingRead === true,
              routingWrite: perms.routingWrite === true,
              auditRead: perms.auditRead === true,
            },
          }
        : {}),
    });
  }

  tabStandard.addEventListener('click', function () {
    setActiveTab('standard');
  });

  tabSso.addEventListener('click', function () {
    setActiveTab('sso');
  });

  tabsContainer.addEventListener('keydown', function (event) {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      setActiveTab('sso');
      tabSso.focus();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setActiveTab('standard');
      tabStandard.focus();
    }
  });

  pwToggle.addEventListener('click', function () {
    const isPassword = passwordInput.type === 'password';
    passwordInput.type = isPassword ? 'text' : 'password';
    pwToggle.setAttribute('aria-pressed', String(isPassword));
    pwToggle.setAttribute('aria-label', isPassword ? tr('login.hidePassword', 'Hide password') : tr('login.showPassword', 'Show password'));
  });

  signupPwToggle.addEventListener('click', function () {
    const isPassword = signupPasswordInput.type === 'password';
    signupPasswordInput.type = isPassword ? 'text' : 'password';
    signupPwToggle.setAttribute('aria-pressed', String(isPassword));
    signupPwToggle.setAttribute('aria-label', isPassword ? tr('login.hidePassword', 'Hide password') : tr('login.showPassword', 'Show password'));
  });

  signupTokenToggle.addEventListener('click', function () {
    const isPassword = signupTokenInput.type === 'password';
    signupTokenInput.type = isPassword ? 'text' : 'password';
    signupTokenToggle.setAttribute('aria-pressed', String(isPassword));
    signupTokenToggle.setAttribute('aria-label', isPassword ? tr('login.hideSetupToken', 'Hide setup token') : tr('login.showSetupToken', 'Show setup token'));
  });

  openSignupBtn.addEventListener('click', function () {
    openSignupView();
  });

  signupBackBtn.addEventListener('click', function () {
    closeSignupView();
    accountInput.focus();
  });

  standardLoginForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!standardAvailable) {
      renderErrorInto(standardStatus, 'login.errStandardDisabled', 'Standard authentication is disabled on this instance.');
      return;
    }
    const account = accountInput.value;
    const password = passwordInput.value;
    if (!account || !password) {
      renderErrorInto(standardStatus, 'login.errMissingCredentials', 'Access blocked: Operator account and password required');
      if (!account) accountInput.focus();
      else passwordInput.focus();
      return;
    }
    signinBtn.disabled = true;
    clearStandardStatus();
    passwordInput.value = '';
    resetPasswordVisibility();
    try {
      const bootstrap = await api('/management/auth/bootstrap');
      if (!bootstrap.ok) throw new Error();
      const control = await bootstrap.json();
      applyCapabilities(control);
      ssoCsrfInput.value = '';
      const result = await api('/management/auth/login', { account, password, csrf: control.csrf });
      if (!result.ok) throw new Error();
      await refresh();
      document.getElementById('signout-btn')?.focus();
    } catch {
      renderErrorInto(standardStatus, 'login.errSignInUnavailable', 'Sign-in unavailable. Check credentials or try again later.');
      void loadCapabilities();
    } finally {
      passwordInput.value = '';
      resetPasswordVisibility();
      signinBtn.disabled = !standardAvailable;
    }
  });

  bootstrapSignupForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!signupAvailable) {
      closeSignupView();
      renderErrorInto(standardStatus, 'login.errSignupDisabled', 'Initial owner setup is disabled on this instance.');
      return;
    }
    const account = signupAccountInput.value;
    const password = signupPasswordInput.value;
    const confirmPassword = signupConfirmInput.value;
    const bootstrapToken = signupTokenInput.value;
    const passwordBytes = utf8Encoder.encode(password).length;

    if (!accountPattern.test(account)) {
      renderErrorInto(
        signupStatus,
        'login.errSignupAccountPattern',
        'Account must be 1-64 lowercase letters, digits, dot, underscore, or hyphen starting with a letter or digit.',
      );
      signupAccountInput.focus();
      return;
    }
    if (passwordBytes < 12 || passwordBytes > 1024 || password.includes('\\u0000')) {
      renderErrorInto(signupStatus, 'login.errSignupPasswordBytes', 'Password must be 12 to 1024 UTF-8 bytes.');
      signupPasswordInput.focus();
      return;
    }
    if (password !== confirmPassword) {
      renderErrorInto(signupStatus, 'login.errSignupPasswordMismatch', 'Passwords do not match.');
      signupConfirmInput.focus();
      return;
    }
    if (bootstrapToken.length < 32) {
      renderErrorInto(signupStatus, 'login.errSignupTokenRequired', 'A valid one-time setup token is required.');
      signupTokenInput.focus();
      return;
    }

    signupSubmitBtn.disabled = true;
    signupBackBtn.disabled = true;
    clearSignupStatus();
    resetSignupSecretFields();
    try {
      const bootstrap = await api('/management/auth/bootstrap');
      if (!bootstrap.ok) throw new Error();
      const control = await bootstrap.json();
      applyCapabilities(control);
      ssoCsrfInput.value = '';
      if (!signupAvailable) {
        renderErrorInto(
          standardStatus,
          'login.errSignupNoLongerAvailable',
          'Initial owner setup is no longer available. Sign in with an existing account.',
        );
        return;
      }
      const result = await api('/management/auth/signup', {
        account,
        password,
        bootstrapToken,
        csrf: control.csrf,
      });
      if (result.status === 201 || result.ok) {
        signupAvailable = false;
        signupViewOpen = false;
        signupAccountInput.value = '';
        syncSignupVisibility();
        accountInput.value = account;
        passwordInput.value = '';
        resetPasswordVisibility();
        renderSuccessInto(
          standardStatus,
          'login.signupSuccess',
          'Owner account created. Bootstrap signup is now disabled. Sign in with your new account.',
        );
        passwordInput.focus();
        return;
      }
      if (result.status === 429) {
        await loadCapabilities();
        if (!signupAvailable) {
          renderErrorInto(
            standardStatus,
            'login.errSignupLocked',
            'Initial owner setup has been locked after repeated invalid attempts.',
          );
        } else {
          renderErrorInto(signupStatus, 'login.errSignupTooMany', 'Too many setup attempts. Wait before trying again.');
        }
        return;
      }
      if (result.status === 403) {
        await loadCapabilities();
        if (!signupAvailable) {
          renderErrorInto(
            standardStatus,
            'login.errSignupDisabledExisting',
            'Initial owner setup is disabled. Sign in with an existing account.',
          );
        } else {
          renderErrorInto(signupStatus, 'login.errSignupRejected', 'Setup request rejected. Verify the one-time token and try again.');
        }
        return;
      }
      renderErrorInto(
        signupStatus,
        'login.errSignupFailed',
        'Initial owner setup failed. Verify the account, password, and one-time setup token.',
      );
    } catch {
      renderErrorInto(signupStatus, 'login.errSignupUnavailable', 'Initial owner setup unavailable. Try again later.');
    } finally {
      resetSignupSecretFields();
      signupSubmitBtn.disabled = false;
      signupBackBtn.disabled = false;
    }
  });

  panelSso.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!ssoAvailable) {
      return;
    }
    ssoContinueBtn.disabled = true;
    ssoCsrfInput.value = '';
    try {
      await loadCapabilities();
      if (ssoAvailable && ssoCsrfInput.value) {
        HTMLFormElement.prototype.submit.call(panelSso);
        return;
      }
      ssoContinueBtn.disabled = !ssoAvailable;
    } catch {
      ssoContinueBtn.disabled = !ssoAvailable;
    }
  });

  window.addEventListener('pageshow', function (event) {
    if (event.persisted) {
      ssoCsrfInput.value = '';
      ssoContinueBtn.disabled = !ssoAvailable;
      void refresh().catch(function () {});
    }
  });

  window.addEventListener('pagehide', function () {
    dashboard.clearSecrets();
  });

  async function signOut() {
    if (signingOut) return;
    signingOut = true;
    clearSessionStatus();
    try {
      const result = await api('/management/auth/logout', { csrf });
      if (!result.ok) throw new Error();
      setActiveTab('standard');
      clearStandardStatus();
      passwordInput.value = '';
      resetPasswordVisibility();
      await refresh();
      accountInput.focus();
    } catch {
      renderErrorInto(sessionStatus, 'login.errSignOutUnconfirmed', 'Sign-out could not be confirmed. Refresh to check the session.');
    } finally {
      signingOut = false;
    }
  }

  refresh().catch(showUnavailable);
})();
`;

const document = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>IAMRouter — Management Console</title>
  ${BRAND_ICON_LINKS}
  <script src="/management-theme.js"></script>
  <link rel="stylesheet" href="/management.css">
</head>
<body>
  <div class="canvas-glows" aria-hidden="true"></div>

  <main class="stage" id="login-stage">
    <!-- LOGIN SCREEN -->
    <section class="card" id="login-view" aria-labelledby="login-title">
      <header class="brand-row">
        <div class="brand-lockup">
          <div class="emblem" aria-hidden="true">
            <svg viewBox="0 0 128 128" width="36" height="36" fill="none">
              <path d="M32 64V98M96 30V64" stroke="var(--ds-mark-ink)" stroke-width="14.8" stroke-linecap="round"/>
              <circle cx="64" cy="64" r="8.5" fill="var(--ds-mark-dot)"/>
            </svg>
          </div>
          <span class="wordmark">IAMRouter</span>
        </div>
        <div class="brand-right">
          <div class="login-lang-switch" id="login-lang-switch" role="group" aria-label="Select interface language">
            <button type="button" class="login-lang-btn" id="login-lang-ko" aria-pressed="false">한국어</button>
            <button type="button" class="login-lang-btn" id="login-lang-en" aria-pressed="true">EN</button>
          </div>
        </div>
      </header>

      <div class="appearance-controls">
        <label for="appearance-palette">Color palette / 색상 팔레트</label>
        <select id="appearance-palette" aria-label="Color palette / 색상 팔레트"></select>
        <label for="appearance-mode">Appearance / 화면 모드</label>
        <select id="appearance-mode"><option value="system">System / 시스템</option><option value="light">Light / 라이트</option><option value="dark">Dark / 다크</option></select>
      </div>
      <div class="header-copy">
        <h1 class="title" id="login-title"><span id="login-title-line1">Unified Built-in</span><br><span id="login-title-line2">Management Login Screen</span></h1>
        <p class="description" id="login-description">Sign in to access the private LLM routing and IAM console. Authorized operators only.</p>
      </div>

      <div class="auth-body">
        <!-- Segmented Switcher -->
        <div class="tabs" role="tablist" aria-label="Authentication method" data-active="standard" id="auth-tabs">
          <div class="tab-indicator" aria-hidden="true"></div>
          <button
            type="button"
            class="tab-btn"
            role="tab"
            id="tab-standard"
            aria-selected="true"
            aria-controls="panel-standard"
          >Standard Authentication</button>
          <button
            type="button"
            class="tab-btn"
            role="tab"
            id="tab-sso"
            aria-selected="false"
            aria-controls="panel-sso"
          >
            <span class="tab-dot" id="sso-tab-dot" aria-hidden="true"></span>
            <span id="tab-sso-label">SSO Authentication</span>
          </button>
        </div>

        <!-- Panel 1: Standard Authentication (Active Default) -->
        <div id="panel-standard" role="tabpanel" aria-labelledby="tab-standard">
          <form id="standard-login-form" novalidate>
            <div class="form-panel">
              <span class="tick tick-tl" aria-hidden="true"></span>
              <span class="tick tick-tr" aria-hidden="true"></span>
              <span class="tick tick-bl" aria-hidden="true"></span>
              <span class="tick tick-br" aria-hidden="true"></span>

              <div class="badge-row">
                <span class="badge badge-pass" id="standard-status-badge">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#3b8251" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  Enabled
                </span>
              </div>

              <div class="field-group">
                <div class="field">
                  <label class="field-label" id="account-label" for="account-input">Account</label>
                  <div class="input-wrap">
                    <input
                      class="input"
                      id="account-input"
                      name="account"
                      type="text"
                      autocomplete="username"
                      maxlength="64"
                      placeholder="Enter your operator account"
                      required
                    >
                  </div>
                </div>

                <div class="field">
                  <label class="field-label" id="password-label" for="password-input">Password</label>
                  <div class="input-wrap">
                    <input
                      class="input has-toggle"
                      id="password-input"
                      name="password"
                      type="password"
                      autocomplete="current-password"
                      placeholder="Enter your password"
                      required
                    >
                    <button
                      type="button"
                      class="pw-toggle"
                      id="pw-toggle"
                      aria-label="Show password"
                      aria-pressed="false"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>

              <!-- Inline Status & Error Feedback Area -->
              <div class="status-area is-empty" id="standard-status" role="status" aria-live="polite"></div>
            </div>

            <!-- Temporary 0-account bootstrap banner (hidden by default and after enrollment) -->
            <div id="bootstrap-banner" class="bootstrap-banner is-hidden">
              <div class="bootstrap-banner-copy">
                <span class="bootstrap-banner-title" id="bootstrap-banner-title">No owner account enrolled</span>
                <span class="bootstrap-banner-sub" id="bootstrap-banner-sub">0-ACCOUNT WINDOW · ONE-TIME TOKEN REQUIRED</span>
              </div>
              <button type="button" class="inline-switch-btn" id="open-signup-btn">Initial Owner Setup</button>
            </div>

            <button type="submit" class="btn-primary" id="signin-btn">Sign in</button>
          </form>

          <!-- One-Time Initial Owner Setup Form (hidden by default and permanently disabled after enrollment) -->
          <form id="bootstrap-signup-form" class="is-hidden" novalidate>
            <div class="form-panel">
              <span class="tick tick-tl" aria-hidden="true"></span>
              <span class="tick tick-tr" aria-hidden="true"></span>
              <span class="tick tick-bl" aria-hidden="true"></span>
              <span class="tick tick-br" aria-hidden="true"></span>

              <div class="badge-row">
                <span class="badge badge-secure">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
                  </svg>
                  <span id="signup-secure-badge-text">Initial Owner Setup</span>
                </span>
                <span class="badge badge-pass">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#3b8251" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  <span id="signup-onetime-badge-text">One-Time</span>
                </span>
              </div>

              <div class="field-group">
                <div class="field">
                  <label class="field-label" id="signup-account-label" for="signup-account-input">Account</label>
                  <div class="input-wrap">
                    <input
                      class="input"
                      id="signup-account-input"
                      name="account"
                      type="text"
                      autocomplete="username"
                      maxlength="64"
                      placeholder="owner.admin"
                      required
                    >
                  </div>
                  <span class="field-hint" id="signup-account-hint">Lowercase a-z, 0-9, ., _, - (starts with letter or digit)</span>
                </div>

                <div class="field">
                  <label class="field-label" id="signup-password-label" for="signup-password-input">Password</label>
                  <div class="input-wrap">
                    <input
                      class="input has-toggle"
                      id="signup-password-input"
                      name="password"
                      type="password"
                      autocomplete="new-password"
                      placeholder="At least 12 UTF-8 bytes"
                      required
                    >
                    <button
                      type="button"
                      class="pw-toggle"
                      id="signup-pw-toggle"
                      aria-label="Show password"
                      aria-pressed="false"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    </button>
                  </div>
                  <span class="field-hint">12-1024 UTF-8 bytes</span>
                </div>

                <div class="field">
                  <label class="field-label" id="signup-confirm-label" for="signup-confirm-input">Confirm Password</label>
                  <div class="input-wrap">
                    <input
                      class="input"
                      id="signup-confirm-input"
                      name="confirmPassword"
                      type="password"
                      autocomplete="new-password"
                      placeholder="Re-enter your password"
                      required
                    >
                  </div>
                </div>

                <div class="field">
                  <label class="field-label" id="signup-token-label" for="signup-token-input">One-Time Setup Token</label>
                  <div class="input-wrap">
                    <input
                      class="input has-toggle"
                      id="signup-token-input"
                      name="bootstrapToken"
                      type="password"
                      autocomplete="off"
                      placeholder="Paste operator bootstrap token"
                      required
                    >
                    <button
                      type="button"
                      class="pw-toggle"
                      id="signup-token-toggle"
                      aria-label="Show setup token"
                      aria-pressed="false"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>

              <div class="status-area is-empty" id="signup-status" role="status" aria-live="polite"></div>
            </div>

            <button type="submit" class="btn-primary" id="signup-submit-btn">Create owner account</button>
            <button type="button" class="btn-secondary" id="signup-back-btn">Back to Sign in</button>
          </form>
        </div>

        <!-- Panel 2: SSO Authentication (OIDC / Keycloak) -->
        <form id="panel-sso" role="tabpanel" aria-labelledby="tab-sso" class="is-hidden" method="post" action="/management/auth/sso/login">
          <input type="hidden" id="sso-csrf-input" name="csrf" value="">
          <div class="form-panel">
            <span class="tick tick-tl" aria-hidden="true"></span>
            <span class="tick tick-tr" aria-hidden="true"></span>
            <span class="tick tick-bl" aria-hidden="true"></span>
            <span class="tick tick-br" aria-hidden="true"></span>

            <div class="badge-row">
              <span class="badge badge-secure">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
                </svg>
                OIDC / Keycloak
              </span>
              <span class="badge badge-muted" id="sso-status-badge">Not configured</span>
            </div>

            <div class="sso-box">
              <div class="sso-provider-row">
                <div>
                  <div class="sso-provider-title" id="sso-provider-title">External Identity Provider</div>
                  <div class="sso-provider-sub" id="sso-provider-sub">Status: Unconfigured</div>
                </div>
              </div>

              <p class="sso-guidance" id="sso-guidance">
                SSO is not configured on this instance. Contact your operator or sign in with Standard Authentication.
              </p>

              <div class="sso-state-switch">
                <span class="sso-state-label" id="sso-state-label">State: Disabled</span>
              </div>
            </div>
          </div>

          <button type="submit" class="btn-primary" id="sso-continue-btn" disabled aria-disabled="true">
            Continue with SSO (Not configured)
          </button>
        </form>

        <div class="help-block">
          <p id="help-line-1">Operator-enrolled accounts only. Contact your administrator if you need access.</p>
        </div>
      </div>
    </section>

  </main>

  <!-- POST-LOGIN UNIFIED ADMIN DASHBOARD (rendered by /management.js with textContent only) -->
  <div class="console is-hidden" id="session-view" aria-label="Management dashboard">
    <div class="status-area is-hidden" id="session-status" role="status" aria-live="polite"></div>
    <div class="console-root" id="dashboard-root"></div>
  </div>


  <script src="/management.js" defer></script>
</body>
</html>`;

const contentSecurityPolicy =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'self'";

export interface ManagementBrowserOptions {
  /** Validated HTTPS OIDC issuer origin, strictly enabling document-only form-action redirect. */
  readonly ssoIssuerOrigin?: string;
}

/** Fixed assets only; private API data is rendered with safe DOM APIs and textContent, never HTML. */
export function managementBrowserResponse(
  request: Request,
  origin: string,
  options?: ManagementBrowserOptions,
): Response | undefined {
  const ssoIssuerOrigin =
    options?.ssoIssuerOrigin !== undefined
      ? validateBuiltinManagementSsoOrigin(options.ssoIssuerOrigin, origin)
      : undefined;
  const url = new URL(request.url);
  const icon = BRAND_ICONS.get(url.pathname);
  if (
    !icon &&
    !['/management', '/management.js', '/management.css', '/management-theme.js'].includes(
      url.pathname,
    )
  )
    return undefined;
  const html = url.pathname === '/management';
  const css = url.pathname === '/management.css';
  const site = request.headers.get('sec-fetch-site');
  const mode = request.headers.get('sec-fetch-mode');
  const dest = request.headers.get('sec-fetch-dest');
  const user = request.headers.get('sec-fetch-user');
  const allowedHtmlSites = ssoIssuerOrigin
    ? ['none', 'same-origin', 'same-site', 'cross-site']
    : ['none', 'same-origin'];
  const valid =
    request.method === 'GET' &&
    !url.search &&
    !url.hash &&
    request.body === null &&
    request.headers.get('host') === new URL(origin).host &&
    !request.headers.has('authorization') &&
    (html
      ? allowedHtmlSites.includes(site ?? '') &&
        mode === 'navigate' &&
        dest === 'document' &&
        (user === null || user === '?1')
      : icon
        ? (site === 'same-origin' || site === 'none') &&
          (dest === 'image' || dest === 'document' || dest === 'empty')
        : css
          ? site === 'same-origin' && mode === 'no-cors' && dest === 'style'
          : site === 'same-origin' && mode === 'no-cors' && dest === 'script') &&
    (!request.headers.has('origin') || request.headers.get('origin') === origin);
  const csp =
    valid && html && ssoIssuerOrigin
      ? contentSecurityPolicy.replace("form-action 'self'", `form-action 'self' ${ssoIssuerOrigin}`)
      : contentSecurityPolicy;
  const headers = {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': html ? 'strict-origin' : 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
    'content-security-policy': csp,
    'content-type': html
      ? 'text/html; charset=utf-8'
      : icon
        ? icon.contentType
        : css
          ? 'text/css; charset=utf-8'
          : 'application/javascript; charset=utf-8',
  };
  const body = html
    ? document
    : icon
      ? icon.body
      : css
        ? managementStylesheet
        : url.pathname === '/management-theme.js'
          ? themePrepaintScript
          : script;
  return new Response(valid ? body : '', {
    status: valid ? 200 : 403,
    headers,
  });
}
