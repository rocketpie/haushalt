'use strict';

const { localDate, localHour, formatGermanDate } = require('./util');

function createReminderService({ store, pushService, config, logger = console }) {
  let timer = null;
  let running = false;

  async function checkNow(now = new Date()) {
    if (running) return { checked: 0, sent: 0, skipped: true };
    running = true;
    try {
      const today = localDate(config.timezone, now);
      const hour = localHour(config.timezone, now);
      const due = store
        .listDueReminders(today)
        .filter((todo) => todo.due_date < today || hour >= config.reminderHour);

      let sent = 0;
      for (const todo of due) {
        // Claiming first makes the reminder idempotent even if the scheduler
        // runs twice (for example after a restart or with two workers).
        if (!store.claimTodoReminder(todo.id)) continue;

        const overdue = todo.due_date < today;
        const body = overdue
          ? `Überfällig: ${todo.title} (fällig am ${formatGermanDate(todo.due_date)})`
          : `Heute fällig: ${todo.title}`;

        const result = await pushService.sendToAll({
          title: 'Haushalt · To-do',
          body,
          url: '/#todos',
          tag: `todo-${todo.id}`,
        });
        sent += result.sent;
        logger.info?.(
          `[reminder] To-do #${todo.id} "${todo.title}" verarbeitet (${result.sent}/${result.total} Push(s)).`,
        );
      }

      return { checked: due.length, sent, skipped: false };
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
      `[reminder] Erinnerungen aktiv (Zeitzone ${config.timezone}, ab ${config.reminderHour}:00 Uhr).`,
    );
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { start, stop, checkNow };
}

module.exports = { createReminderService };
