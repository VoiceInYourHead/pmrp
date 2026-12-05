/**
 * Общая точка отправки сообщений через сокет системы.
 *
 * Канал "system.{id}" требует флага "socket": true в system.json.
 */

export const SOCKET_NAMESPACE = "system.fixers-losers";

/**
 * Отправить сообщение всем клиентам системы.
 * @param {string} type - Тип сообщения.
 * @param {object} payload - Данные сообщения.
 * @returns {boolean} - Удалось ли отправить.
 */
export function emitSocketMessage(type, payload = {}) {
  if (!game.socket) {
    console.warn("Fixers-Losers | Сокет недоступен: синхронизация между клиентами невозможна.");
    return false;
  }

  try {
    game.socket.emit(SOCKET_NAMESPACE, {
      ...payload,
      type,
      senderId: game.user.id
    });
    return true;
  } catch (error) {
    console.error("Fixers-Losers | Не удалось отправить сообщение сокета:", error);
    return false;
  }
}
