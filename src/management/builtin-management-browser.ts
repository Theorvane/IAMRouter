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

  function safeStorageRemove(key) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && localStorage.removeItem)
        localStorage.removeItem(key);
    } catch {}
  }
  const PAGE_ORIGIN = typeof location !== 'undefined' && location ? String(location.origin) : '';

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

  let playgroundSession = createPlaygroundSession();
  function syncMemoryWarning() {
    const warning = document.getElementById('memory-warning');
    if (warning) warning.textContent = playgroundSession.eraseFailed ? tr('playground.memoryErase') : '';
  }
  i18n.subscribe(syncMemoryWarning);
  const dashboard = mountManagementDashboard({
    mountPlayground: function (root, options) {
      return mountPlaygroundPanel({ root: root, document: document,
        session: playgroundSession, parseMarkdown: parsePlaygroundMarkdown,
        canSend: options.canSend, enabled: options.enabled, navigate: options.navigate, canOpen: options.canOpen,
        t: function (key, vars) { return i18n.t(key, key, vars); },
        now: function () { return Date.now(); },
        storage: { get: key => localStorage.getItem(key), set: safeStorageSet, remove: safeStorageRemove },
        origin: PAGE_ORIGIN,
        request: dashboardRequest,
        copy: function (text) { return navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error()); },
        unauthorized: function () { playgroundSession.clear(); void refresh().catch(showUnavailable); } });
    },
    mountSelfService: function (root, mode, canWrite, options) {
      return mountModelRouterPanel({ root: root, heading: false, document: document, mode: mode, canWrite: canWrite, openRouting: options.openRouting,
        onAccountIssues: options.onAccountIssues,
        providerCatalog: ${JSON.stringify(PROVIDER_CATALOG.map(({ kind, name, protocol, authMechanism, apiBasePath }) => ({ kind, name, protocol, authMechanism, apiBasePath }))).replaceAll('<', '\\u003c')},
        locale: i18n.getLocale(), translate: function (key, fallback) { return i18n.t(key, fallback); }, request: dashboardRequest,
        copy: function (text) { return navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error()); },
        unauthorized: function () { void refresh().catch(showUnavailable); } });
    },
    mountGuardrails:(r,p)=>{var g=window.IAMRouterGuardrails;return g?.mountRoutingGuardrailsPanel({root:r,document,request:dashboardRequest,permissions:{routingRead:p?.routingRead===true,routingWrite:p?.routingWrite===true},i18n})},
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
    syncMemoryWarning();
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
    const playgroundPrincipal = typeof session.principalId === 'string' && session.principalId.trim() ? session.principalId : '';
    if (playgroundSession.scope !== playgroundPrincipal) {
      playgroundSession.clear();
      playgroundSession = createPlaygroundSession(
        playgroundPrincipal,
        { get: key => localStorage.getItem(key), set: safeStorageSet, remove: safeStorageRemove },
        PAGE_ORIGIN,
      );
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

      <div class="header-copy">
        <h1 class="title" id="login-title"><span id="login-title-line1">Unified Built-in</span><br><span id="login-title-line2">Management Login Screen</span></h1>
        <p class="description" id="login-description">Sign in to access the private LLM routing and IAM console. Authorized operators only.</p>
        <div id="memory-warning" role="alert" class="status-msg"></div>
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


  <script src="/management-guardrails.js" defer></script>
  <script src="/management.js" defer></script>
</body>
</html>`;

const guardrailsScript =
  // biome-ignore lint/suspicious/noTemplateCurlyInString: minified browser IIFE intentionally contains template literals
  'var IAMRouterGuardrails=(()=>{var ce=Object.defineProperty;var Ke=Object.getOwnPropertyDescriptor;var Me=Object.getOwnPropertyNames;var Ee=Object.prototype.hasOwnProperty;var Ce=(e,n)=>{for(var s in n)ce(e,s,{get:n[s],enumerable:!0})},Ue=(e,n,s,d)=>{if(n&&typeof n=="object"||typeof n=="function")for(let l of Me(n))!Ee.call(e,l)&&l!==s&&ce(e,l,{get:()=>n[l],enumerable:!(d=Ke(n,l))||d.enumerable});return e};var qe=e=>Ue(ce({},"__esModule",{value:!0}),e);var Be={};Ce(Be,{DEFAULT_ALERT_THRESHOLD_PERCENT:()=>Le,ROUTING_GUARDRAILS_COPY:()=>Pe,ROUTING_GUARDRAILS_PATH:()=>pe,ROUTING_GUARDRAILS_SCOPE_KINDS:()=>Q,UNVERIFIED_PROVIDER_KINDS:()=>Oe,draftFromGuardrailScope:()=>oe,emptyGuardrailDraft:()=>X,evaluateGuardrailLists:()=>Ye,mountRoutingGuardrailsPanel:()=>He,normalizeGuardrailScope:()=>ye,utcGuardrailWindows:()=>xe,validateGuardrailDraft:()=>Ge});var pe="/management/v1/routing/guardrails",Q=["org","principal","key","router","provider_account"],Le=80,Oe=["nvidia","ollama","zhipu","groq","google","mistral"],Ze={title:"Routing guardrails",subtitle:"Scoped guardrails for providers, models, regions, strict ZDR, session affinity, budgets and alerts. Reset windows use UTC calendar day and month boundaries.",loading:"Loading routing guardrails...",empty:"No routing guardrail scopes are configured. Create the first scope below.",readOnly:"Read-only: your principal can view routing guardrails but cannot change them.",denied:"Access denied. Your principal cannot manage routing guardrails.",invalid:"The routing guardrails input is invalid. Correct the listed values.",serverInvalid:"The server rejected the routing guardrails request as invalid.",conflict:"Conflict: the saved scope changed on the server. The edit was not retried or saved. Reload the latest scope before editing again.",unavailable:"Routing guardrails are unavailable. Reload or try again.",invalidResponse:"The server returned an invalid routing guardrails response. Reload to try again.",unconfirmed:"The save could not be confirmed. The server may have applied it. Reload the latest routing guardrail scope before editing or retrying.",insertDuplicateScope:"A scope with this kind and ID is already loaded. Select the existing row or reload instead of inserting it again.",insertSecondOrg:"Only one organization scope is allowed. Select the loaded organization row or reload instead of inserting another organization.",saved:"Saved. The form shows the confirmed server state.",saving:"Saving...",actionSave:"Save",actionReload:"Reload",scopeSection:"Scope",scopeKind:"Scope kind",scopeId:"Scope ID",version:"Version",generation:"Generation",newScope:"New scope",existingScope:"Existing scope (optimistic concurrency)",expectedInsert:"Expected concurrency: none (insert).",expectedUpdate:"Expected concurrency: exact saved version and generation.",scopeKindOrg:"Organization (org)",scopeKindPrincipal:"Principal (principal)",scopeKindKey:"API key (key)",scopeKindRouter:"Router (router)",scopeKindProviderAccount:"Provider account (provider_account)",scopePicker:"Configured scope",listsSection:"Allow and deny lists",allowedProviders:"Allowed providers",deniedProviders:"Denied providers",allowedModels:"Allowed models",deniedModels:"Denied models",allowedRegions:"Allowed regions",deniedRegions:"Denied regions",listAllowConfigured:"Restrict allowlist (unchecked keeps omitted or null unrestricted; enabled empty list denies all)",listDenyConfigured:"Configure denylist (unchecked keeps omitted or null; enabled empty list denies nothing)",listPlaceholder:"One entry per line",denyPrecedence:"Deny entries always take precedence over allow entries, even when the same entry appears in both lists. An omitted or null allowlist is unrestricted; an enabled empty allowlist denies all entries; an enabled empty denylist denies nothing.",zdrSection:"Strict ZDR and session affinity",requireZdr:"Require strict ZDR",zdrWarning:"Strict ZDR fails closed without dated administrator-reviewed evidence and forbids stored content and cache reuse. All six live providers remain unverified: nvidia, ollama, zhipu, groq, google, mistral.",sessionAffinity:"Enable X-Session-Id session affinity (router scope only; default off)",sessionAffinityNote:"Session affinity is an opt-in equal-best-tier tie-breaker and never overrides a valid Jev winner, IAM deny, health, quota, caps or ZDR gates.",capsSection:"Caps, alerts and UTC windows",dailyUsdMicros:"Daily USD cap (micro-USD, integer >= 0)",monthlyUsdMicros:"Monthly USD cap (micro-USD, integer >= 0)",dailyTokens:"Daily token cap (integer >= 0)",monthlyTokens:"Monthly token cap (integer >= 0)",requestsPerMinute:"Requests per minute (integer >= 1)",requestsPerDay:"Requests per day (integer >= 1)",alertThreshold:"Alert threshold percent (1-99; default 80 when a cap is configured)",capsNote:"Blank caps are uncapped. No monetary defaults are invented. Totals reset on UTC calendar day and month boundaries; 100% is the hard stop.",utcWindows:"Current UTC reset windows",utcDayWindow:"UTC day window",utcMonthWindow:"UTC month window",utcUnavailable:"UTC reset windows unavailable.",errorInvalidScopeKind:"Invalid scope kind.",errorInvalidScopeId:"Scope ID must be 1-256 characters matching the identifier format without control characters or wildcards.",errorInvalidExpected:"Expected version and generation must be positive safe integers or insert (none).",errorInvalidRequireZdr:"Require strict ZDR must be a boolean.",errorInvalidSessionAffinity:"Session affinity is router-only and must be a boolean.",errorInvalidListEntry:"List entries must be trimmed non-empty strings of at most 256 characters without control characters.",errorInvalidDailyUsdMicros:"Daily USD micros must be a safe integer >= 0 or blank.",errorInvalidMonthlyUsdMicros:"Monthly USD micros must be a safe integer >= 0 or blank.",errorInvalidDailyTokens:"Daily tokens must be a safe integer >= 0 or blank.",errorInvalidMonthlyTokens:"Monthly tokens must be a safe integer >= 0 or blank.",errorInvalidRequestsPerMinute:"Requests per minute must be a safe integer >= 1 or blank.",errorInvalidRequestsPerDay:"Requests per day must be a safe integer >= 1 or blank.",errorInvalidAlertThreshold:"Alert threshold must be an integer between 1 and 99 or blank."},Ne={title:"라우팅 보호 규칙",subtitle:"공급자, 모델, 지역, 엄격한 ZDR, 세션 친화성, 예산 및 경고에 대한 범위별 보호 규칙입니다. 재설정 창은 UTC 달력 일 및 월 경계를 사용합니다.",loading:"라우팅 보호 규칙 불러오는 중...",empty:"구성된 라우팅 보호 규칙 범위가 없습니다. 아래에서 첫 범위를 만드세요.",readOnly:"읽기 전용: 이 주체는 라우팅 보호 규칙을 볼 수 있지만 변경할 수 없습니다.",denied:"접근 거부: 이 주체는 라우팅 보호 규칙을 관리할 수 없습니다.",invalid:"라우팅 보호 규칙 입력이 유효하지 않습니다. 표시된 값을 수정하세요.",serverInvalid:"서버가 라우팅 보호 규칙 요청을 유효하지 않은 것으로 거부했습니다.",conflict:"충돌: 서버의 저장된 범위가 변경되었습니다. 편집 내용은 자동 재시도되거나 저장되지 않았습니다. 다시 편집하기 전에 최신 범위를 새로고침하세요.",unavailable:"라우팅 보호 규칙을 지금 사용할 수 없습니다. 새로고침하거나 다시 시도하세요.",invalidResponse:"서버가 유효하지 않은 라우팅 보호 규칙 응답을 반환했습니다. 새로고침하세요.",unconfirmed:"저장을 확인할 수 없습니다. 서버가 이미 반영했을 수 있습니다. 다시 편집하거나 재시도하기 전에 최신 라우팅 보호 규칙 범위를 새로고침하세요.",insertDuplicateScope:"이 종류와 ID의 범위가 이미 로드되어 있습니다. 다시 삽입하지 말고 기존 행을 선택하거나 새로고침하세요.",insertSecondOrg:"조직 범위는 하나만 허용됩니다. 다른 조직을 삽입하지 말고 로드된 조직 행을 선택하거나 새로고침하세요.",saved:"저장했습니다. 양식에 확인된 서버 상태가 표시됩니다.",saving:"저장 중...",actionSave:"저장",actionReload:"새로고침",scopeSection:"범위",scopeKind:"범위 종류",scopeId:"범위 ID",version:"버전",generation:"세대",newScope:"새 범위",existingScope:"기존 범위(낙관적 동시성)",expectedInsert:"예상 동시성: 없음(삽입).",expectedUpdate:"예상 동시성: 저장된 정확한 버전과 세대.",scopeKindOrg:"조직(org)",scopeKindPrincipal:"주체(principal)",scopeKindKey:"API 키(key)",scopeKindRouter:"라우터(router)",scopeKindProviderAccount:"공급자 계정(provider_account)",scopePicker:"구성된 범위",listsSection:"허용 및 거부 목록",allowedProviders:"허용 공급자",deniedProviders:"거부 공급자",allowedModels:"허용 모델",deniedModels:"거부 모델",allowedRegions:"허용 지역",deniedRegions:"거부 지역",listAllowConfigured:"허용 목록 제한(선택 해제 시 생략 또는 null 무제한 유지, 활성화된 빈 목록은 모두 거부)",listDenyConfigured:"거부 목록 구성(선택 해제 시 생략 또는 null 유지, 활성화된 빈 목록은 아무것도 거부하지 않음)",listPlaceholder:"한 줄에 하나씩 입력",denyPrecedence:"거부 항목은 같은 항목이 두 목록에 모두 있어도 항상 허용 항목보다 우선합니다. 생략되거나 null인 허용 목록은 무제한이고, 활성화된 빈 허용 목록은 모두 거부하며, 활성화된 빈 거부 목록은 아무것도 거부하지 않습니다.",zdrSection:"엄격한 ZDR 및 세션 친화성",requireZdr:"엄격한 ZDR 요구",zdrWarning:"엄격한 ZDR은 날짜가 기록된 관리자 검토 증거가 없으면 차단되고 저장된 콘텐츠와 캐시 재사용을 금지합니다. 현재 여섯 개 활성 공급자 모두 미검증 상태입니다: nvidia, ollama, zhipu, groq, google, mistral.",sessionAffinity:"X-Session-Id 세션 친화성 사용(라우터 범위 전용, 기본 꺼짐)",sessionAffinityNote:"세션 친화성은 동등 최선 등급에서 선택적으로 쓰는 동점 처리이며 유효한 Jev 승자, IAM 거부, 상태, 할당량, 상한 또는 ZDR 게이트를 절대 덮어쓰지 않습니다.",capsSection:"상한, 경고 및 UTC 창",dailyUsdMicros:"일일 USD 상한(마이크로 USD, 정수 >= 0)",monthlyUsdMicros:"월간 USD 상한(마이크로 USD, 정수 >= 0)",dailyTokens:"일일 토큰 상한(정수 >= 0)",monthlyTokens:"월간 토큰 상한(정수 >= 0)",requestsPerMinute:"분당 요청 수(정수 >= 1)",requestsPerDay:"일일 요청 수(정수 >= 1)",alertThreshold:"경고 임계값 퍼센트(1-99, 상한이 설정되면 기본 80)",capsNote:"비어 있는 상한은 무제한입니다. 금액 기본값은 임의로 만들지 않습니다. 합계는 UTC 달력 일 및 월 경계에서 재설정되며 100%는 강제 중지입니다.",utcWindows:"현재 UTC 재설정 창",utcDayWindow:"UTC 일 창",utcMonthWindow:"UTC 월 창",utcUnavailable:"UTC 재설정 창을 표시할 수 없습니다.",errorInvalidScopeKind:"범위 종류가 유효하지 않습니다.",errorInvalidScopeId:"범위 ID는 제어 문자나 와일드카드 없이 식별자 형식의 1-256자여야 합니다.",errorInvalidExpected:"예상 버전과 세대는 양의 안전한 정수이거나 삽입(없음)이어야 합니다.",errorInvalidRequireZdr:"엄격한 ZDR 요구는 불리언이어야 합니다.",errorInvalidSessionAffinity:"세션 친화성은 라우터 전용이며 불리언이어야 합니다.",errorInvalidListEntry:"목록 항목은 제어 문자 없는 256자 이하의 공백이 제거된 비어 있지 않은 문자열이어야 합니다.",errorInvalidDailyUsdMicros:"일일 USD 마이크로는 0 이상의 안전한 정수 또는 빈 값이어야 합니다.",errorInvalidMonthlyUsdMicros:"월간 USD 마이크로는 0 이상의 안전한 정수 또는 빈 값이어야 합니다.",errorInvalidDailyTokens:"일일 토큰은 0 이상의 안전한 정수 또는 빈 값이어야 합니다.",errorInvalidMonthlyTokens:"월간 토큰은 0 이상의 안전한 정수 또는 빈 값이어야 합니다.",errorInvalidRequestsPerMinute:"분당 요청 수는 1 이상의 안전한 정수 또는 빈 값이어야 합니다.",errorInvalidRequestsPerDay:"일일 요청 수는 1 이상의 안전한 정수 또는 빈 값이어야 합니다.",errorInvalidAlertThreshold:"경고 임계값은 1에서 99 사이의 정수 또는 빈 값이어야 합니다."},Pe={en:Ze,ko:Ne},$e={invalid_scope_kind:"errorInvalidScopeKind",invalid_scope_id:"errorInvalidScopeId",invalid_expected:"errorInvalidExpected",invalid_require_zdr:"errorInvalidRequireZdr",invalid_session_affinity:"errorInvalidSessionAffinity",invalid_list_entry:"errorInvalidListEntry",invalid_daily_usd_micros:"errorInvalidDailyUsdMicros",invalid_monthly_usd_micros:"errorInvalidMonthlyUsdMicros",invalid_daily_tokens:"errorInvalidDailyTokens",invalid_monthly_tokens:"errorInvalidMonthlyTokens",invalid_requests_per_minute:"errorInvalidRequestsPerMinute",invalid_requests_per_day:"errorInvalidRequestsPerDay",invalid_alert_threshold:"errorInvalidAlertThreshold"},ke={org:"scopeKindOrg",principal:"scopeKindPrincipal",key:"scopeKindKey",router:"scopeKindRouter",provider_account:"scopeKindProviderAccount"},fe=[["allowedProviders","allowedProviders","listAllowConfigured"],["deniedProviders","deniedProviders","listDenyConfigured"],["allowedModels","allowedModels","listAllowConfigured"],["deniedModels","deniedModels","listDenyConfigured"],["allowedRegions","allowedRegions","listAllowConfigured"],["deniedRegions","deniedRegions","listDenyConfigured"]],de=[["dailyUsdMicros","dailyUsdMicros",0,"invalid_daily_usd_micros"],["monthlyUsdMicros","monthlyUsdMicros",0,"invalid_monthly_usd_micros"],["dailyTokens","dailyTokens",0,"invalid_daily_tokens"],["monthlyTokens","monthlyTokens",0,"invalid_monthly_tokens"],["requestsPerMinute","requestsPerMinute",1,"invalid_requests_per_minute"],["requestsPerDay","requestsPerDay",1,"invalid_requests_per_day"]],ze=new Set(["scopeKind","scopeId","version","generation","requireZdr","sessionAffinityEnabled","allowedProviders","deniedProviders","allowedModels","deniedModels","allowedRegions","deniedRegions","dailyUsdMicros","monthlyUsdMicros","dailyTokens","monthlyTokens","requestsPerMinute","requestsPerDay","alertThresholdPercent"]),We=/^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/u;function ge(e){for(let n=0;n<e.length;n++){let s=e.charCodeAt(n);if(s<32||s===127)return!0}return!1}function Ae(e){return typeof e=="string"&&e.length>=1&&e.length<=256&&!ge(e)&&We.test(e)}function se(e){return typeof e=="number"&&Number.isSafeInteger(e)&&e>=1}function ae(e){return typeof e=="object"&&e!==null&&!Array.isArray(e)}function N(){return{mode:"omit",text:"",base:"omit"}}function $(){return{text:"",base:"omit"}}function Y(e,n){if(!Object.hasOwn(e,n))return N();let s=e[n];return s===null?{mode:"null",text:"",base:"null"}:{mode:"list",text:(Array.isArray(s)?s:[]).join(`\n`),base:"null"}}function V(e,n){if(!Object.hasOwn(e,n))return $();let s=e[n];return s===null?{text:"",base:"null"}:{text:typeof s=="number"?String(s):"",base:"null"}}function X(){return{scopeKind:"org",scopeId:"",expected:null,requireZdr:!1,sessionAffinityEnabled:!1,allowedProviders:N(),deniedProviders:N(),allowedModels:N(),deniedModels:N(),allowedRegions:N(),deniedRegions:N(),dailyUsdMicros:$(),monthlyUsdMicros:$(),dailyTokens:$(),monthlyTokens:$(),requestsPerMinute:$(),requestsPerDay:$(),alertThresholdPercent:""}}function oe(e){let n=e;return{scopeKind:e.scopeKind,scopeId:e.scopeId,expected:{version:e.version,generation:e.generation},requireZdr:e.requireZdr===!0,sessionAffinityEnabled:e.sessionAffinityEnabled===!0,allowedProviders:Y(n,"allowedProviders"),deniedProviders:Y(n,"deniedProviders"),allowedModels:Y(n,"allowedModels"),deniedModels:Y(n,"deniedModels"),allowedRegions:Y(n,"allowedRegions"),deniedRegions:Y(n,"deniedRegions"),dailyUsdMicros:V(n,"dailyUsdMicros"),monthlyUsdMicros:V(n,"monthlyUsdMicros"),dailyTokens:V(n,"dailyTokens"),monthlyTokens:V(n,"monthlyTokens"),requestsPerMinute:V(n,"requestsPerMinute"),requestsPerDay:V(n,"requestsPerDay"),alertThresholdPercent:e.alertThresholdPercent===void 0?"":String(e.alertThresholdPercent)}}function H(e,n){if(e.mode==="omit")return;if(e.mode==="null")return null;let s=e.text.split(/\\r?\\n/u),d=new Set,l=[],r=!1;for(let g of s){let m=g.trim();if(m.length!==0){if(m.length>256||ge(m)){r=!0;continue}d.has(m)||(d.add(m),l.push(m))}}if(r){n.push("invalid_list_entry");return}return l}function je(e,n,s,d){let l=e.text.trim();if(l.length===0)return e.base==="omit"?void 0:null;if(!/^[0-9]+$/u.test(l)){d.push(s);return}let r=Number(l);if(!Number.isSafeInteger(r)||r<n){d.push(s);return}return r}function Ge(e){let n=[],s=e.scopeKind;Q.includes(s)||n.push("invalid_scope_kind"),Ae(e.scopeId)||n.push("invalid_scope_id"),e.expected!==null&&(!ae(e.expected)||!se(e.expected.version)||!se(e.expected.generation))&&n.push("invalid_expected"),typeof e.requireZdr!="boolean"&&n.push("invalid_require_zdr"),(typeof e.sessionAffinityEnabled!="boolean"||e.sessionAffinityEnabled&&s!=="router")&&n.push("invalid_session_affinity");let d=H(e.allowedProviders,n),l=H(e.deniedProviders,n),r=H(e.allowedModels,n),g=H(e.deniedModels,n),m=H(e.allowedRegions,n),w=H(e.deniedRegions,n),i={};for(let[P,,b,q]of de)i[P]=je(e[P],b,q,n);let f,x=e.alertThresholdPercent.trim();if(x.length>0)if(/^[0-9]+$/u.test(x)){let P=Number(x);Number.isSafeInteger(P)&&P>=1&&P<=99?f=P:n.push("invalid_alert_threshold")}else n.push("invalid_alert_threshold");if(n.length>0)return{ok:!1,write:null,errors:n};let v={scopeKind:e.scopeKind,scopeId:e.scopeId,expected:e.expected,requireZdr:e.requireZdr};e.scopeKind==="router"&&(v.sessionAffinityEnabled=e.sessionAffinityEnabled),d!==void 0&&(v.allowedProviders=d),l!==void 0&&(v.deniedProviders=l),r!==void 0&&(v.allowedModels=r),g!==void 0&&(v.deniedModels=g),m!==void 0&&(v.allowedRegions=m),w!==void 0&&(v.deniedRegions=w);for(let[P]of de){let b=i[P];b!==void 0&&(v[P]=b)}return f!==void 0&&(v.alertThresholdPercent=f),{ok:!0,write:v,errors:[]}}function Fe(e){if(e===null)return null;if(!Array.isArray(e))return;let n=new Set,s=[];for(let d of e){if(typeof d!="string")return;let l=d.trim();if(l.length===0||l.length>256||ge(l))return;n.has(l)||(n.add(l),s.push(l))}return s}function Se(e,n){if(e===null)return null;if(typeof e=="number"&&Number.isSafeInteger(e)&&e>=n)return e}function ye(e){if(!ae(e))return null;for(let r of Object.keys(e))if(!ze.has(r))return null;let n=e.scopeKind;if(typeof n!="string"||!Q.includes(n)||!Ae(e.scopeId)||!se(e.version)||!se(e.generation))return null;let s=e.requireZdr;if(s!==void 0&&typeof s!="boolean")return null;let d=e.sessionAffinityEnabled;if(d!==void 0&&typeof d!="boolean"||d===!0&&n!=="router")return null;let l={scopeKind:n,scopeId:e.scopeId,version:e.version,generation:e.generation};s!==void 0&&(l.requireZdr=s),d!==void 0&&(l.sessionAffinityEnabled=d);for(let[r]of fe){if(!Object.hasOwn(e,r))continue;let g=Fe(e[r]);if(g===void 0)return null;l[r]=g}for(let r of["dailyUsdMicros","monthlyUsdMicros","dailyTokens","monthlyTokens"]){if(!Object.hasOwn(e,r))continue;let g=Se(e[r],0);if(g===void 0)return null;l[r]=g}for(let r of["requestsPerMinute","requestsPerDay"]){if(!Object.hasOwn(e,r))continue;let g=Se(e[r],1);if(g===void 0)return null;l[r]=g}if(Object.hasOwn(e,"alertThresholdPercent")){let r=e.alertThresholdPercent;if(typeof r!="number"||!Number.isInteger(r)||r<1||r>99)return null;l.alertThresholdPercent=r}return l}function Ye(e,n){let s=(l,r)=>Array.isArray(l)&&l.includes(r),d=(l,r)=>!Array.isArray(l)||l.includes(r);return s(e.deniedProviders,n.providerKind)||!d(e.allowedProviders,n.providerKind)||s(e.deniedModels,n.modelId)||!d(e.allowedModels,n.modelId)||s(e.deniedRegions,n.region)||!d(e.allowedRegions,n.region)?"deny":"allow"}function te(e,n,s){let d=new Date(0);return d.setUTCFullYear(e,n,s),d.setUTCHours(0,0,0,0),d.getTime()}function J(e,n){return String(e).padStart(n,"0")}function xe(e){if(typeof e!="number"||!Number.isSafeInteger(e)||e<0)return null;let n=new Date(e);if(Number.isNaN(n.getTime()))return null;let s=n.getUTCFullYear(),d=n.getUTCMonth(),l=n.getUTCDate(),r=te(s,d,l),g=te(s,d,l+1),m=te(s,d,1),w=te(s,d+1,1);return{day:{key:`utc-day:${J(s,4)}-${J(d+1,2)}-${J(l,2)}`,startIso:new Date(r).toISOString(),endIso:new Date(g).toISOString()},month:{key:`utc-month:${J(s,4)}-${J(d+1,2)}`,startIso:new Date(m).toISOString(),endIso:new Date(w).toISOString()}}}function Ve(e){if(!ae(e)||!Array.isArray(e.scopes))return null;let n=[],s=new Set,d;for(let l of e.scopes){let r=ye(l);if(!r)return null;let g=`${r.scopeKind}\\0${r.scopeId}`;if(s.has(g))return null;if(r.scopeKind==="org"){if(d!==void 0&&d!==r.scopeId)return null;d=r.scopeId}s.add(g),n.push(r)}return n}function He(e){let n=e.document,s=()=>e.permissions.routingRead===!0,d=()=>e.permissions.routingWrite===!0,l=e.locale==="ko"?"ko":"en",r=!1,g=0,m,w=!1,i="loading",f="loading",x=[],v=[],P=null,b=X(),q=!1,A={},B=!1,le,c=t=>Pe[l][t];function o(t,h,y){let a=n.createElement(t);return h!==void 0&&a.setAttribute("class",h),y!==void 0&&(a.textContent=y),a}function K(t,h){t.disabled=h,h?t.setAttribute("disabled",""):t.removeAttribute("disabled")}function z(t,h="og-guardrails-input",y="text"){let a=o("input",h);return a.type=y,a.setAttribute("type",y),a.setAttribute("name",t),a.setAttribute("id",`og-guardrails-${t}`),a}function ue(t){if(!B)return t;let y=A.scopeKind?.value,a={...t,scopeKind:typeof y=="string"&&Q.includes(y)?y:t.scopeKind,scopeId:A.scopeId?.value??t.scopeId,expected:t.expected,requireZdr:A.requireZdr?.checked===!0,sessionAffinityEnabled:A.sessionAffinityEnabled?.checked===!0,alertThresholdPercent:A.alertThresholdPercent?.value??t.alertThresholdPercent};t.expected!==null&&(a.scopeKind=t.scopeKind,a.scopeId=t.scopeId),a.scopeKind!=="router"&&(a.sessionAffinityEnabled=!1);for(let[p]of fe){let R=t[p],u=A[`${p}Configured`],G=A[p],M=u?u.checked===!0:R.mode==="list";a[p]=M?{mode:"list",text:G?.value??R.text,base:R.base}:{mode:R.base,text:"",base:R.base}}for(let[p]of de){let R=t[p];a[p]={text:A[p]?.value??R.text,base:R.base}}return a}function ve(){r||w||!d()||i==="conflict"||(P=null,b=X(),x=[],f=v.length===0?"empty":void 0,i=v.length===0?"empty":"ready",S())}function _e(){let t=o("aside","og-guardrails-windows");t.append(o("h3",void 0,c("utcWindows")));let h=typeof e.now=="function"?e.now():Date.now(),y=xe(h);if(!y)return t.append(o("p",void 0,c("utcUnavailable"))),t;let a=`${c("utcDayWindow")}: ${y.day.key} [${y.day.startIso}, ${y.day.endIso})`,p=`${c("utcMonthWindow")}: ${y.month.key} [${y.month.startIso}, ${y.month.endIso})`;return t.append(o("p",void 0,a),o("p",void 0,p)),t}function S(){if(r)return;A={},B=!1;let t=o("section","og-guardrails");if(t.setAttribute("aria-label",c("title")),t.setAttribute("data-state",i),t.setAttribute("aria-busy",w||i==="loading"?"true":"false"),i==="hidden"){t.setAttribute("hidden",""),e.root.replaceChildren(t);return}let h=o("header","og-guardrails-header");if(h.append(o("h2","og-guardrails-title",c("title")),o("p","og-guardrails-subtitle",c("subtitle"))),t.append(h),f!==void 0){let a=o("p","og-guardrails-status",c(f));a.setAttribute("role",i==="invalid"||i==="conflict"||i==="unavailable"||i==="denied"?"alert":"status"),a.setAttribute("data-notice",f),t.append(a)}if(x.length>0){let a=o("ul","og-guardrails-errors");a.setAttribute("role","alert");let p=[...new Set(x)];for(let R of p)a.append(o("li",void 0,c($e[R])));t.append(a)}let y=q&&i!=="loading"&&i!=="denied";if(y){let a=!d()||w||i==="read-only"||i==="conflict",p=o("div","og-guardrails-form"),R=o("section","og-guardrails-scope");if(R.append(o("h3",void 0,c("scopeSection"))),v.length>0){let D=o("label",void 0,c("scopePicker"));D.setAttribute("for","og-guardrails-scopePicker");let I=o("select","og-guardrails-select");I.setAttribute("name","scopePicker"),I.setAttribute("id","og-guardrails-scopePicker");for(let k=0;k<v.length;k++){let _=v[k];if(!_)continue;let F=o("option",void 0,`${c(ke[_.scopeKind])} - ${_.scopeId}`);F.setAttribute("value",String(k)),F.value=String(k),I.append(F)}if(d()){let k=o("option",void 0,c("newScope"));k.setAttribute("value","new"),k.value="new",I.append(k)}I.value=P===null?"new":String(P);let E=w||i==="conflict";K(I,E),A.scopePicker=I,I.addEventListener("change",()=>{if(r||E)return;if(I.value==="new"){ve();return}let k=Number(I.value);if(!Number.isSafeInteger(k)||k<0||k>=v.length)return;let _=v[k];_&&(P=k,b=oe(_),x=[],f=d()?void 0:"readOnly",i=d()?"ready":"read-only",S())}),R.append(D,I)}let u=o("label",void 0,c("scopeKind"));u.setAttribute("for","og-guardrails-scopeKind");let G=o("select","og-guardrails-select");G.setAttribute("name","scopeKind"),G.setAttribute("id","og-guardrails-scopeKind");for(let D of Q){let I=o("option",void 0,c(ke[D]));I.setAttribute("value",D),I.value=D,G.append(I)}G.value=b.scopeKind;let M=b.expected!==null;K(G,M||a),A.scopeKind=G,M||G.addEventListener("change",()=>{r||a||(b=ue(b),b.scopeKind!=="router"&&(b.sessionAffinityEnabled=!1),b.expected=null,x=[],S())});let W=o("label",void 0,c("scopeId"));W.setAttribute("for","og-guardrails-scopeId");let T=z("scopeId");T.value=b.scopeId,K(T,M||a),A.scopeId=T;let L=o("p","og-guardrails-concurrency");b.expected===null?L.textContent=c("expectedInsert"):L.append(o("span",void 0,`${c("version")}: ${b.expected.version}`)," - ",o("span",void 0,`${c("generation")}: ${b.expected.generation}`)," - ",o("span",void 0,c("expectedUpdate"))),R.append(u,G,W,T,L),p.append(R);let C=o("section","og-guardrails-lists");C.append(o("h3",void 0,c("listsSection")));for(let[D,I,E]of fe){let k=b[D],_=o("div","og-guardrails-field"),F=o("label",void 0,c(I));F.setAttribute("for",`og-guardrails-${D}`);let O=z(`${D}Configured`,"og-guardrails-check","checkbox");O.checked=k.mode==="list",O.setAttribute("aria-label",`${c(I)} - ${c(E)}`),K(O,a),A[`${D}Configured`]=O;let Z=o("textarea","og-guardrails-textarea");Z.setAttribute("name",D),Z.setAttribute("id",`og-guardrails-${D}`),Z.setAttribute("placeholder",c("listPlaceholder")),Z.value=k.mode==="list"?k.text:"";let De=()=>K(Z,a||O.checked!==!0);De(),O.addEventListener("change",()=>{r||De()}),A[D]=Z,_.append(F,O,o("span",void 0,c(E)),Z),C.append(_)}C.append(o("p","og-guardrails-note",c("denyPrecedence"))),p.append(C);let ne=o("section","og-guardrails-zdr");ne.append(o("h3",void 0,c("zdrSection")));let he=o("div","og-guardrails-field"),re=z("requireZdr","og-guardrails-check","checkbox");re.checked=b.requireZdr,K(re,a),A.requireZdr=re;let Re=o("label",void 0,c("requireZdr"));if(Re.setAttribute("for","og-guardrails-requireZdr"),he.append(re,Re),ne.append(he,o("p","og-guardrails-warning",c("zdrWarning"))),b.scopeKind==="router"){let D=o("div","og-guardrails-field"),I=z("sessionAffinityEnabled","og-guardrails-check","checkbox");I.checked=b.sessionAffinityEnabled,K(I,a),A.sessionAffinityEnabled=I;let E=o("label",void 0,c("sessionAffinity"));E.setAttribute("for","og-guardrails-sessionAffinityEnabled"),D.append(I,E),ne.append(D,o("p","og-guardrails-note",c("sessionAffinityNote")))}p.append(ne);let ie=o("section","og-guardrails-caps");ie.append(o("h3",void 0,c("capsSection")));for(let[D,I]of de){let E=o("div","og-guardrails-field"),k=o("label",void 0,c(I));k.setAttribute("for",`og-guardrails-${D}`);let _=z(D);_.setAttribute("inputmode","numeric"),_.value=b[D].text,K(_,a),A[D]=_,E.append(k,_),ie.append(E)}let we=o("div","og-guardrails-field"),Ie=o("label",void 0,c("alertThreshold"));Ie.setAttribute("for","og-guardrails-alertThresholdPercent");let j=z("alertThresholdPercent");j.setAttribute("inputmode","numeric"),j.setAttribute("placeholder",String(80)),j.value=b.alertThresholdPercent,K(j,a),A.alertThresholdPercent=j,we.append(Ie,j),ie.append(we,o("p","og-guardrails-note",c("capsNote"))),p.append(ie),B=!0,t.append(p)}if(t.append(_e()),i!=="denied"){let a=o("div","og-guardrails-actions");if(y){let u=o("button","og-guardrails-button og-guardrails-save",c("actionSave"));u.setAttribute("type","button"),u.setAttribute("name","save");let G=w||!d()||i==="read-only"||i==="conflict"||i==="loading";K(u,G),u.addEventListener("click",M=>{M.preventDefault(),!G&&Te()}),a.append(u)}if(y&&d()){let u=o("button","og-guardrails-button og-guardrails-new-scope",c("newScope"));u.setAttribute("type","button"),u.setAttribute("name","newScope");let G=w||i==="conflict";K(u,G),u.addEventListener("click",M=>{M.preventDefault(),!G&&ve()}),a.append(u)}let p=o("button","og-guardrails-button og-guardrails-reload",c("actionReload"));p.setAttribute("type","button"),p.setAttribute("name","reload");let R=w||i==="loading";K(p,R),p.addEventListener("click",u=>{u.preventDefault(),!R&&ee()}),a.append(p),t.append(a)}e.root.replaceChildren(t)}function U(){q=!1,v=[],P=null,b=X(),x=[],A={},B=!1}async function ee(){if(r||w)return;if(!s()){U(),i="denied",f="denied",S();return}++g,m?.abort();let t=g,h=new AbortController;m=h,U(),i="loading",f="loading",S();try{let y=await e.request(pe,{method:"GET",signal:h.signal});if(r||t!==g)return;if(!y.ok){m=void 0,U(),i=y.status===404?"hidden":y.status===403?"denied":y.status===400?"invalid":y.status===409?"conflict":"unavailable",f=i==="hidden"?void 0:i==="denied"?"denied":i==="invalid"?"serverInvalid":i==="conflict"?"conflict":"unavailable",S();return}let a;try{a=await y.json()}catch{if(r||t!==g)return;m=void 0,U(),i="unavailable",f="invalidResponse",S();return}if(r||t!==g)return;let p=Ve(a);if(!p){m=void 0,U(),i="unavailable",f="invalidResponse",S();return}m=void 0,q=!0,v=p;let R=v[0];P=R?0:null,b=R?oe(R):X(),x=[],f=void 0,i=d()?v.length===0?"empty":"ready":"read-only",f=i==="empty"?"empty":i==="read-only"?"readOnly":void 0,S()}catch{if(r||t!==g)return;m=void 0,U(),i="unavailable",f="unavailable",S()}}async function Te(){if(r||w||!q||!d()||i==="conflict"||i==="loading"||i==="denied"||i==="hidden"||i==="read-only")return;b=ue(b);let t=Ge(b);if(!t.ok||!t.write){x=t.errors,i="invalid",f="invalid",w=!1,S();return}let h=t.write;if(h.expected===null){let p=v.some(u=>u.scopeKind===h.scopeKind&&u.scopeId===h.scopeId),R=!p&&h.scopeKind==="org"&&v.some(u=>u.scopeKind==="org");if(p||R){x=[],i="invalid",f=p?"insertDuplicateScope":"insertSecondOrg",w=!1,S();return}}x=[],f="saving",w=!0,++g,m?.abort();let y=g,a=new AbortController;m=a,S();try{let p=await e.request(pe,{method:"PUT",body:h,signal:a.signal});if(r||y!==g)return;if(!p.ok){m=void 0,w=!1,p.status===404?(U(),i="hidden",f=void 0):p.status===403?(i="denied",f="denied"):p.status===400?(i="invalid",f="serverInvalid"):p.status===409?(i="conflict",f="conflict"):(i="unavailable",f="unconfirmed"),S();return}let R;try{R=await p.json()}catch{if(r||y!==g)return;m=void 0,w=!1,i="unavailable",f="unconfirmed",S();return}if(r||y!==g)return;let u=ae(R)?ye(R.scope):null,G=u!==null&&(u.scopeKind!==h.scopeKind||u.scopeId!==h.scopeId),M=u!==null&&h.expected!==null&&(u.version<=h.expected.version||u.generation<=h.expected.generation);if(!u||G||M){m=void 0,w=!1,i="unavailable",f="unconfirmed",S();return}if(h.expected===null){let T=v.some(C=>C.scopeKind===u.scopeKind&&C.scopeId===u.scopeId),L=!T&&u.scopeKind==="org"&&v.some(C=>C.scopeKind==="org");if(T||L){m=void 0,w=!1,i="unavailable",f=T?"insertDuplicateScope":"insertSecondOrg",S();return}}m=void 0,w=!1;let W=v.findIndex(T=>T.scopeKind===u.scopeKind&&T.scopeId===u.scopeId);W>=0?(v=v.map((T,L)=>L===W?u:T),P=W):(v=[...v,u],P=v.length-1),b=oe(u),q=!0,x=[],i=d()?"ready":"read-only",f="saved",S()}catch{if(r||y!==g)return;m=void 0,w=!1,i="unavailable",f="unconfirmed",S()}}function be(){r||(r=!0,++g,m?.abort(),m=void 0,w=!1,le?.(),le=void 0,U(),f=void 0,e.root.replaceChildren())}function me(t){if(!(r||t===l)){if(B&&(b=ue(b)),l=t,++g,m?.abort(),m=void 0,w&&(w=!1,f==="saving"&&(f=void 0)),i==="loading"){ee();return}f==="saving"&&(f=void 0),S()}}return e.i18n&&(l=e.i18n.getLocale()==="ko"?"ko":"en",typeof e.i18n.subscribe=="function"&&(le=e.i18n.subscribe(t=>me(t)))),ee(),{dispose:be,logout(){be()},reload(){return ee()},setLocale:me,getState(){return i}}}return qe(Be);})();\n';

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
    ![
      '/management',
      '/management.js',
      '/management-guardrails.js',
      '/management.css',
      '/management-theme.js',
    ].includes(url.pathname)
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
        : url.pathname === '/management-guardrails.js'
          ? guardrailsScript
          : url.pathname === '/management-theme.js'
            ? themePrepaintScript
            : script;
  return new Response(valid ? body : '', {
    status: valid ? 200 : 403,
    headers,
  });
}
