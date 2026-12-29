/**
 * Serializes asynchronous work per key (e.g. per normalized userPhone)
 * so rapid consecutive messages from the same user cannot race or
 * overwrite session state.
 */
export class UserMessageQueue {
  constructor() {
    this.queues = new Map();
  }

  /**
   * Enqueue a task for a specific key.
   * Tasks for different keys execute concurrently; tasks for the same key
   * execute strictly in FIFO order.
   *
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  enqueue(key, task) {
    const previous = this.queues.get(key) || Promise.resolve();

    const current = previous
      .catch(() => {
        // Isolate previous task failure so subsequent messages still process.
      })
      .then(() => task());

    const cleanup = current.finally(() => {
      if (this.queues.get(key) === cleanup) {
        this.queues.delete(key);
      }
    });

    this.queues.set(key, cleanup);
    return current;
  }

  /**
   * Number of keys currently with active/pending work.
   * @returns {number}
   */
  get activeCount() {
    return this.queues.size;
  }
}
