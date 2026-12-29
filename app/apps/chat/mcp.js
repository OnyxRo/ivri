// MCP servers for the Claude Code session in Ask. Ivri writes the config to userData\mcp.json and passes it
// with --mcp-config, so nothing in ~/.claude or the ivri-assistant folder
// changes, and the config follows the settings below:
//
//   mcp.googleCalendar     off  @cocal/google-calendar-mcp
//   mcp.googleTasks        off  @scottie-will/google-tasks-mcp
//   mcp.googleCredentials       the Desktop OAuth client JSON both Google
//                               servers sign in with (gcp-oauth.keys.json)
//
// The Google servers can't use Ivri's own Google sign-in (its tokens are
// encrypted for Ivri alone, and it doesn't ask for the Tasks scope), so each
// signs in once by itself. They stay out of the config until they're turned
// on and the credentials file exists. 
const fs = require("fs");
const path = require("path");

// { mcpServers } for these settings.
function buildMcpConfig({ get, userData, exists = fs.existsSync }) {
  const servers = {};
  const creds = get("mcp.googleCredentials");
  const google = (pkg, tokens) => ({
    type: "stdio",
    command: "npx",
    args: ["-y", pkg],
    env: { GOOGLE_OAUTH_CREDENTIALS: creds, ...tokens },
  });
  const haveCreds = !!creds && exists(creds);
  if (get("mcp.googleCalendar") && haveCreds) {
    servers["google-calendar"] = google("@cocal/google-calendar-mcp", { GOOGLE_CALENDAR_MCP_TOKEN_PATH: path.join(userData, "mcp", "google-calendar-tokens.json") });
  }
  if (get("mcp.googleTasks") && haveCreds) servers["google-tasks"] = google("@scottie-will/google-tasks-mcp", {});
  return { mcpServers: servers };
}

// Writes the config and returns its path, or null when there's nothing to
// give (or no userData, as in unit tests)
function writeMcpConfig(opts) {
  if (!opts.userData) return null;
  const cfg = buildMcpConfig(opts);
  if (!Object.keys(cfg.mcpServers).length) return null;
  const file = path.join(opts.userData, "mcp.json");
  try {
    const text = JSON.stringify(cfg, null, 2);
    let old = null;
    try { old = fs.readFileSync(file, "utf8"); } catch {}
    if (old !== text) fs.writeFileSync(file, text);
    return file;
  } catch {
    return null;
  }
}

module.exports = { buildMcpConfig, writeMcpConfig };
