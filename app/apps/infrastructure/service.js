// Infrastructure: what the assistant can use on this PC. The list, the guides
// it reads and the installers live in app/infrastructure; this app shows them
// (window/, a page in Ivri Home) and hands a setup to Ask.
const path = require("path");
const S = require("../../infrastructure/status");

function create(ctx) {
  const get = (k) => ctx.settings.get(k);
  const item = (id) => { const i = S.find(String(id)); if (!i) throw new Error("That isn't on the list"); return i; };
  return {
    methods: {
      list: () => S.list({ get }),
      guide: (id) => S.guide(item(id).id),
      // Puts the request in Ask's prompt. Nothing runs until you press Enter.
      setUp(id) {
        const i = item(id);
        ctx.emit("ask", { text: `Set up "${i.name}" on this PC. Read ${S.guidePath(i)} first, tell me what it installs, then do it and check that it works. ` });
        return true;
      },
      setSwitch(id, on) {
        const i = item(id);
        if (!i.setting) throw new Error("That has no switch");
        ctx.settings.set(i.setting, !!on);
        return S.list({ get });
      },
      openFolder: () => ctx.external.openPath(path.join(__dirname, "..", "..", "infrastructure")),
    },
  };
}
module.exports = create;
