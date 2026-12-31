// Where Beacon's data comes from: ready-made databases on this project's
// GitHub page (feed.js). The first download is started by hand from the
// Beacon page; after that a daily job picks up whatever changed.
const path = require("path");
const { waitOnline } = require("../../core/net");
const { createFeed } = require("./feed");

module.exports = (ctx, { liveDb, whileClosed, warm, trackedNow, billAlerts }) => {
  const feed = createFeed({ dir: path.dirname(liveDb), log: ctx.log, swap: (fn) => whileClosed(fn) });
  async function get({ signal } = {}) {
    const first = !feed.ready();
    const before = first ? null : await Promise.resolve(trackedNow()).catch(() => null);
    const r = await feed.update({ signal });
    if (r.updated.includes("ma_politics")) {
      const ready = warm();
      if (!first) { await ready; await billAlerts(before, ctx.log).catch((err) => ctx.log.warn("bill alerts failed", { error: err.message })); }
    }
    return r;
  }
  ctx.schedule.add({
    id: "data", label: "Beacon data", schedule: { daily: "07:15" }, important: false, builtIn: true,
    timeoutMs: 2 * 60 * 60 * 1000,
    precheck: () => (feed.ready() ? null : "Beacon's data hasn't been downloaded yet"),
    run: async ({ signal, log }) => {
      if (!(await waitOnline({ minutes: 10, signal, log }))) return { skipped: "No internet connection" };
      const r = await get({ signal });
      return r.updated.length ? { message: `Updated ${r.updated.join(", ")}` } : { skipped: "Nothing new" };
    },
  });
  return { get: () => get(), size: () => feed.size(), status: () => ({ canGet: true, ready: feed.ready(), running: feed.running(), progress: feed.progress() }) };
};
