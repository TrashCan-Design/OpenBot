import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { BASE_IMAGE_DIGEST, BASE_IMAGE_LABEL, CUA_DRIVER_VERSION, DRIVER_LABEL, IMAGE_LAYER_LABEL, IMAGE_LAYER_VERSION, MANAGED_LABEL } from "../container-computer.ts";
import { PIDS_LIMIT, SHARED_DESKTOP_MEMORY_BYTES } from "../container-limits.ts";
import { VPS_CONTAINER_LABEL, VPS_IMAGE, VPS_MANAGED_LABEL, VPS_VIEWER_LABEL } from "../vps-computer.ts";

const file = process.env.FAKE_SHARED_VPS_STATE!;
const state = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const command = args[0];
const image = `sha256:${"a".repeat(64)}`;
const oldImage = `sha256:${"d".repeat(64)}`;
const labels = {
  [MANAGED_LABEL]: "1", [DRIVER_LABEL]: CUA_DRIVER_VERSION,
  [BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST, [IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION,
};
const imageDetail = { Id: image, Config: { Labels: labels } };
const out = (value: unknown) => process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
const save = () => writeFileSync(file, JSON.stringify(state));
const missing = () => { process.stderr.write("Error: No such object: fixture\n"); process.exit(1); };
const detail = () => ({
  Id: state.id, Name: `/${state.name}`, Image: state.current ? image : oldImage,
  Config: { Image: state.current ? VPS_IMAGE : "old-image", Env: ["VNC_PW=fixture-password"], Labels: {
    ...labels, [VPS_MANAGED_LABEL]: "1", [VPS_CONTAINER_LABEL]: state.name, [VPS_VIEWER_LABEL]: "1",
  } },
  State: { Running: state.running, Status: state.running ? "running" : "exited" },
  NetworkSettings: { Networks: { bridge: { IPAddress: "172.17.0.9" } }, Ports: {} }, Mounts: [],
  HostConfig: { NetworkMode: "bridge", Memory: SHARED_DESKTOP_MEMORY_BYTES, PidsLimit: PIDS_LIMIT, CapDrop: ["ALL"], CapAdd: ["SETUID", "SETGID"],
    Privileged: false, IpcMode: "private", CgroupnsMode: "private", RestartPolicy: { Name: "unless-stopped" }, PortBindings: {} },
});
if (command === "image") {
  if (!state.image) missing();
  out([imageDetail]);
} else if (command === "inspect" || command === "container" && args[1] === "inspect") {
  if (!state.exists || ![state.name, state.id].includes(args.at(-1))) missing();
  if (args[1] === VPS_IMAGE && !state.image) missing();
  if (args[1] === VPS_IMAGE && state.viewerDelayMs) await new Promise(resolve => setTimeout(resolve, state.viewerDelayMs));
  out(args[1] === VPS_IMAGE ? [imageDetail, detail()] : [detail()]);
} else if (command === "container" && args[1] === "ls") {
  if (state.exists) out(`${state.id}\n`);
} else if (command === "info") {
  out(String(16 * 1024 ** 3));
} else if (command === "pull") {
  out("pulled");
} else if (command === "build") {
  for await (const _chunk of process.stdin) { /* Docker consumes the build context on stdin. */ }
  state.image = true; save(); out("built");
} else if (command === "rm") {
  if (args.at(-1) !== state.id) throw new Error("Removal must address the confirmed immutable container ID");
  state.exists = false; save();
} else if (command === "run") {
  state.exists = true; state.current = true; state.running = true;
  state.id = "e".repeat(64); state.name = args[args.indexOf("--name") + 1]; save(); out(state.id);
} else if (command === "stop" || command === "start") {
  state.running = command === "start"; save();
} else if (command === "exec" && args.includes("/usr/bin/socat")) {
  if (!state.running || !args.includes(state.id) || args.at(-1) !== "TCP4:127.0.0.1:6901") missing();
  let request = "";
  for await (const chunk of process.stdin) {
    request += chunk.toString();
    if (!request.includes("\r\n\r\n")) continue;
    const key = /^Sec-WebSocket-Key: (.+)$/im.exec(request)?.[1];
    if (!key || !request.startsWith("GET /websockify ")) throw new Error("Invalid viewer handshake");
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    out(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    process.stdout.write(Buffer.concat([Buffer.from([0x82, 12]), Buffer.from("RFB 003.008\n")]));
    request = "";
  }
} else if (command === "exec") {
  if (args.at(-1) === "--version") out(`cua-driver ${CUA_DRIVER_VERSION}`);
  else if (args.at(-1) === `cua-driver ${CUA_DRIVER_VERSION}`) out("desktop-ready");
  else if (args.includes("health_report")) out({ schema_version: "1", overall: "ok", checks: [] });
  else out("{}");
} else {
  throw new Error(`Unexpected shared VPS Docker command: ${args.join(" ")}`);
}
