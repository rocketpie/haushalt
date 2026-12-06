'use strict';

const webpush = require('web-push');

function createPushService({ store, config, logger = console }) {
  const envKeys =
    config.vapid.publicKey && config.vapid.privateKey
      ? { publicKey: config.vapid.publicKey, privateKey: config.vapid.privateKey }
      : null;
  const hasPartialKeys =
    Boolean(config.vapid.publicKey) !== Boolean(config.vapid.privateKey);
  if (!envKeys && hasPartialKeys) {
    logger.warn?.(
      '[push] VAPID_PUBLIC_KEY und VAPID_PRIVATE_KEY müssen gemeinsam gesetzt werden. Ignoriere unvollständige Konfiguration.',
    );
  }

  let publicKey = envKeys ? envKeys.publicKey : store.getMeta('vapid_public_key');
  let privateKey = envKeys ? envKeys.privateKey : store.getMeta('vapid_private_key');

  if (!publicKey || !privateKey) {
    const keys = webpush.generateVAPIDKeys();
    publicKey = keys.publicKey;
    privateKey = keys.privateKey;
    store.setMeta('vapid_public_key', publicKey);
    store.setMeta('vapid_private_key', privateKey);
    logger.info?.('[push] Neues VAPID-Schlüsselpaar erzeugt und in SQLite gespeichert.');
  }

  webpush.setVapidDetails(config.vapid.subject, publicKey, privateKey);

  async function sendToSubscription(subscription, payload) {
    try {
      await webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        },
        JSON.stringify(payload),
        { TTL: 60 * 60 * 12, urgency: 'normal' },
      );
      return true;
    } catch (error) {
      const status = error.statusCode;
      if (status === 404 || status === 410) {
        store.deletePushSubscriptionById(subscription.id);
        logger.info?.(`[push] Abgelaufenes Abonnement entfernt (${status}).`);
      } else {
        logger.warn?.(
          `[push] Zustellung fehlgeschlagen (${status || 'network'}): ${error.message}`,
        );
      }
      return false;
    }
  }

  async function sendToAll(payload) {
    const subscriptions = store.listPushSubscriptions();
    const results = await Promise.allSettled(
      subscriptions.map((subscription) => sendToSubscription(subscription, payload)),
    );
    const sent = results.filter((result) => result.status === 'fulfilled' && result.value).length;
    return { sent, failed: results.length - sent, total: results.length };
  }

  async function sendToEmail(email, payload) {
    const subscriptions = store.listPushSubscriptionsForEmail(email);
    const results = await Promise.allSettled(
      subscriptions.map((subscription) => sendToSubscription(subscription, payload)),
    );
    const sent = results.filter((result) => result.status === 'fulfilled' && result.value).length;
    return { sent, failed: results.length - sent, total: results.length };
  }

  return {
    publicKey,
    sendToSubscription,
    sendToAll,
    sendToEmail,
  };
}

module.exports = { createPushService };
