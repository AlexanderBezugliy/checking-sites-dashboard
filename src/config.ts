/** Точки расширения: URL статуса, интервал обновления, подписи Telegram. */

export const config = {
  remoteStatusUrl:
    "https://raw.githubusercontent.com/AlexanderBezugliy/checking-sites/main/status.json",
  /**
   * Ряд кликов по дням: старые сутки плюс свежий добор из Search Console.
   * Живой status.json клики не приносит, поэтому панель читает этот файл.
   */
  gscHistoryUrl: "/gsc-history.json",
  /**
   * Запасной снимок, если своего ряда ещё нет.
   * Используется, только когда в текущем файле показов нет.
   */
  gscFallbackStatusUrl:
    "https://raw.githubusercontent.com/AlexanderBezugliy/checking-sites/e3fbec2c2eccbaebd6b81685ccb028d135fe1627/status.json",
  localStatusUrl: "/status.json",
  refreshMs: 5 * 60 * 1000,
  telegramBot: "@checkingsites111_bot",
  telegramChannel: "MONITOR",
} as const;
