const test = require("node:test");
const assert = require("node:assert");
const { parseCameras, switchCommand } = require("../core/camera");

test("parseCameras reads one or many devices and marks which are on", () => {
  const one = JSON.stringify({ FriendlyName: "Brio 101", InstanceId: "USB\VID_046D&PID_094D&MI_00\6&F0F", Status: "OK", Present: true });
  assert.deepStrictEqual(parseCameras(one), [{ name: "Brio 101", id: "USB\VID_046D&PID_094D&MI_00\6&F0F", on: true }]);
  const many = JSON.stringify([
    { FriendlyName: "HP True Vision HD Camera", InstanceId: "A", Status: "Error", Present: true },
    { FriendlyName: "HP FHD Webcam 620/625", InstanceId: "B", Status: "Unknown", Present: false },
    { FriendlyName: "Brio 101", InstanceId: "C", Status: "OK", Present: true },
  ]);
  assert.deepStrictEqual(parseCameras(many).map((c) => [c.name, c.on]), [["HP True Vision HD Camera", false], ["Brio 101", true]]);
  assert.deepStrictEqual(parseCameras(""), []);
});

test("switchCommand elevates and encodes the device id safely", () => {
  const cmd = switchCommand("USB\VID_0408&PID_5489&MI_00\it's", false);
  assert.match(cmd, /-Verb RunAs/);
  const enc = cmd.match(/-EncodedCommand (\S+)'/)[1];
  const inner = Buffer.from(enc, "base64").toString("utf16le");
  assert.strictEqual(inner, "Disable-PnpDevice -InstanceId 'USB\VID_0408&PID_5489&MI_00\it''s' -Confirm:$false");
  assert.match(Buffer.from(switchCommand("X", true).match(/-EncodedCommand (\S+)'/)[1], "base64").toString("utf16le"), /^Enable-PnpDevice/);
});
