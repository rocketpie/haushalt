'use strict';

// Shared browser detection for Web Push. Used by app.js (service worker
// registration) and notifications.js (troubleshooting page) so both agree on
// what the device can
// actually do. Feature detection first; the user agent is only used to decide
// which instructions to show.
//
// On iOS, Web Push is available exclusively to Home Screen web apps. A regular
// Safari tab does not expose `PushManager` at all, and third-party browsers
// (Firefox, Opera, Chrome, Edge) never get it. See docs/notifications.md.

(() => {
  const ua = navigator.userAgent;

  function browserInfo() {
    if (/FxiOS\//.test(ua)) return { id: 'firefox', label: 'Firefox' };
    if (/OPiOS\//.test(ua)) return { id: 'opera', label: 'Opera' };
    if (/CriOS\//.test(ua)) return { id: 'chrome', label: 'Chrome' };
    if (/EdgiOS\//.test(ua)) return { id: 'edge', label: 'Edge' };
    if (/GSA\//.test(ua)) return { id: 'google-app', label: 'Google-App' };
    if (/(Instagram|FBAN|FBAV|FB_IAB|Line\/|Snapchat|Pinterest)/.test(ua)) {
      return { id: 'in-app', label: 'In-App-Browser' };
    }
    if (/Firefox\//.test(ua)) return { id: 'firefox', label: 'Firefox' };
    if (/OPR\//.test(ua)) return { id: 'opera', label: 'Opera' };
    if (/Edg\//.test(ua)) return { id: 'edge', label: 'Edge' };
    if (/Chrome\//.test(ua)) return { id: 'chrome', label: 'Chrome' };
    if (/Safari\//.test(ua)) return { id: 'safari', label: 'Safari' };
    return { id: 'other', label: 'Unbekannter Browser' };
  }

  function isStandalone() {
    if (navigator.standalone === true) return true;
    try {
      // WebKit reports `fullscreen` instead of `standalone` for some Home Screen
      // web apps (WebKit bug 264218), so accept both.
      return (
        window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches
      );
    } catch {
      return false;
    }
  }

  function detect() {
    // iPadOS reports a desktop-class user agent; touch points give it away.
    const ipados = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
    const ios = /iPhone|iPad|iPod/.test(ua) || ipados;
    const version = ua.match(/OS (\d+)[_.](\d+)/);
    const info = browserInfo();

    const notificationAvailable = typeof Notification !== 'undefined';
    const pushAvailable = 'PushManager' in window;
    const workerAvailable = 'serviceWorker' in navigator;

    return {
      ios,
      ipados,
      iosVersion: version ? Number(`${version[1]}.${version[2]}`) : null,
      standalone: isStandalone(),
      browser: info.id,
      browserLabel: info.label,
      notificationAvailable,
      pushAvailable,
      workerAvailable,
      supported: notificationAvailable && pushAvailable && workerAvailable,
      permission: notificationAvailable ? Notification.permission : 'unsupported',
      secureContext: Boolean(window.isSecureContext),
      userAgent: ua,
    };
  }

  // Returns the single state the UI should explain. `granted` still needs a
  // subscription check; callers turn it into `active` or `granted-no-sub`.
  function guideState(env = detect()) {
    if (env.ios) {
      if (env.iosVersion !== null && env.iosVersion < 16.4) return 'ios-too-old';
      if (!env.standalone) {
        return env.browser === 'safari' ? 'ios-add-to-home' : 'ios-wrong-browser';
      }
    }
    if (!env.secureContext) return 'insecure';
    if (!env.supported) return 'unsupported';
    if (env.permission === 'denied') return 'blocked';
    if (env.permission === 'granted') return 'granted';
    return 'can-ask';
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replaceAll('-', '+').replaceAll('_', '/');
    const rawData = window.atob(base64);
    const output = new Uint8Array(rawData.length);
    for (let index = 0; index < rawData.length; index += 1) {
      output[index] = rawData.charCodeAt(index);
    }
    return output;
  }

  let registrationPromise = null;

  function register() {
    if (!('serviceWorker' in navigator)) {
      return Promise.reject(new Error('Service Worker werden von diesem Browser nicht unterstützt.'));
    }
    if (!registrationPromise) {
      registrationPromise = navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .catch((error) => {
          registrationPromise = null;
          throw error;
        });
    }
    return registrationPromise;
  }

  async function getSubscription() {
    if (!('serviceWorker' in navigator)) return null;
    const registration = await register();
    return registration.pushManager.getSubscription();
  }

  function onDisplayModeChange(callback) {
    try {
      window.matchMedia('(display-mode: standalone)').addEventListener?.('change', callback);
    } catch {
      // Older Safari only supports addListener; a reload handles it.
    }
  }

  window.HaushaltPush = {
    detect,
    guideState,
    isStandalone,
    urlBase64ToUint8Array,
    register,
    getSubscription,
    onDisplayModeChange,
  };
})();
