'use strict';

const { localDate, localMinuteOfDay, formatGermanDate, formatTimeString } = require('./util');

function createReminderService({ store, pushService, config, logger = console }) {
  let timer = null;
  let running = false;

  async function checkNow(now = new Date()) {
    if (running) return { checked: 0, sent: 0, skipped: true };
    running = true;
    try {
      const today = localDate(config.timezone, now);
      const nowMinute = localMinuteOfDay(config.timezone, now);
      const due = store.listDueReminders(today);

      let checked = 0;
      let sent = 0;
      for (const todo of due) {
        const overdue = todo.due_date < today;

        for (const target of store.listReminderTargets(todo.id)) {
          const reminderHour = target.reminder_hour ?? config.reminderHour;
          const reminderMinute = target.reminder_minute ?? 0;
          if (!overdue && nowMinute < reminderHour * 60 + reminderMinute) continue;

          // Claiming per user makes the reminder idempotent without stopping
          // other household members from receiving it at their own time.
          if (!store.claimTodoReminderForUser(todo.id, target.email)) continue;
          store.markTodoReminded(todo.id);
          checked += 1;

          const body = overdue
            ? `Überfällig: ${todo.title} (fällig am ${formatGermanDate(todo.due_date)})`
            : `Heute fällig: ${todo.title}`;

          const result = await pushService.sendToEmail(target.email, {
            title: 'Haushalt · To-do',
            body,
            url: '/todos',
            tag: `todo-${todo.id}`,
          });
          sent += result.sent;
          logger.info?.(
            `[reminder] To-do #${todo.id} "${todo.title}" für ${target.email} um ${formatTimeString(
              reminderHour,
              reminderMinute,
            )} verarbeitet (${result.sent}/${result.total} Push(s)).`,
          );
        }
      }

      return { checked, sent, skipped: false };
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    const tick = () => {
      checkNow().catch((error) => logger.error?.(`[reminder] Fehler: ${error.message}`));
    };
    const startup = setTimeout(tick, 5_000);
    startup.unref?.();
    timer = setInterval(tick, 60_000);
    timer.unref?.();
    logger.info?.(
      `[reminder] Erinnerungen aktiv (Zeitzone ${config.timezone}, Standard ${formatTimeString(
        config.reminderHour,
      )} Uhr; pro Nutzer einstellbar).`,
    );
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { start, stop, checkNow };
}

module.exports = { createReminderService };
