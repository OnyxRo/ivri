// The IPC convention, in one place so main, preload and tests agree.
//
//   app:<id>:<method>   renderer -> main, request and reply (ipcRenderer.invoke)
//   ivri:event          main -> renderer, { name: "<id>:<event>", payload }
//   ivri:emit           renderer -> main, fire and forget, (name, payload)
//
// Replies are wrapped as { ok: true, value } or { ok: false, error } so an
// app's error message reaches the panel intact (Electron otherwise prefixes
// it with "Error invoking remote method").
const ID = /^[a-z][a-z0-9-]{0,31}$/;
const METHOD = /^[a-z][a-zA-Z0-9]{0,47}$/;

function channel(id, method) {
  if (!ID.test(id)) throw new Error(`Bad app id: ${id}`);
  if (!METHOD.test(method)) throw new Error(`Bad method name: ${method}`);
  return `app:${id}:${method}`;
}

function parseChannel(ch) {
  const m = /^app:([a-z][a-z0-9-]*):([a-z][a-zA-Z0-9]*)$/.exec(ch);
  return m ? { id: m[1], method: m[2] } : null;
}

async function wrap(fn, args) {
  try {
    return { ok: true, value: await fn(...args) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function unwrap(reply) {
  if (reply && reply.ok) return reply.value;
  throw new Error(reply && reply.error ? reply.error : "No reply");
}

module.exports = { channel, parseChannel, wrap, unwrap, ID, METHOD, EVENT: "ivri:event", EMIT: "ivri:emit" };
